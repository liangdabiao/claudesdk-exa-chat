import { query } from "@anthropic-ai/claude-agent-sdk";
import path from "path";
import dotenv from "dotenv";
import { MessageQueue } from "./message-queue.js";
import { fileLog } from "./logger.js";

dotenv.config({ override: true });

export interface SDKMessage {
  type: string;
  subtype?: string;
  session_id?: string;
  message?: { role: string; content: any };
  result?: string;
  total_cost_usd?: number;
  duration_ms?: number;
}

export class AgentSession {
  private queue: MessageQueue;
  private outputIterator: AsyncIterator<SDKMessage> | null = null;
  public sdkSessionId: string | null = null;
  private started = false;

  constructor() {
    this.queue = new MessageQueue();
  }

  private ensureStarted() {
    if (this.started) return;
    this.started = true;

    fileLog("Agent", "Starting SDK | MODEL:", process.env.MODEL || "sonnet", "| BASE_URL:", process.env.ANTHROPIC_BASE_URL || "(default)");

    try {
      const stream = query({
        prompt: this.queue as any,
        options: {
          cwd: path.resolve(process.cwd()),
          settingSources: ["project"],
          allowedTools: [
            "Skill", "Task", "Read", "Write", "Glob", "Grep", "TodoWrite",
            "mcp__exa__web_search_advanced",
            "mcp__exa__web_search_advanced_exa",
          ],
          systemPrompt: `你是 ExaChat，一个专业的 AI 搜索研究助手，集成 Exa 搜索引擎的专业研究能力。

你拥有 3 个核心技能：

一、企业调研 (company-research)
- 通过 Exa 搜索企业信息、竞争对手、新闻、社交媒体、LinkedIn
- 支持 company/news/tweet/people 四个维度
- 动态搜索量调整，2-3个查询变体并行
- Task Agent 隔离，保持主上下文清洁
- 只使用 web_search_advanced 工具

二、外贸市场调研 (foreign-trade-research)
- 5步深度调研法：竞争格局 → 深度拆解 → 对比矩阵 → 多源验证 → 生成报告
- 覆盖品牌商/制造商/经销商三类角色
- TOP20 公司名单（品牌商TOP7 + 制造商TOP7 + 经销商TOP6）
- 每家公司5维度分析：背景/产品线/定价/客户/优劣势
- 多源交叉验证确保数据准确性
- 生成 5000-8000 字完整调研报告
- 只使用 web_search_advanced_exa 工具

三、项目管理 (effective-harnesses)
- 项目初始化、feature 管理、进度追踪
- 支持 /harness-init, /harness-add, /harness-status, /harness-complete

工具使用规则：
1. 企业调研只用 web_search_advanced
2. 外贸调研只用 web_search_advanced_exa
3. 始终通过 Task Agent 隔离搜索，不污染主上下文
4. 标注信息来源，保证数据可追溯
5. 用中文回复用户

文件输出：
- 调研报告 → exa_reports/[主题]/
  ├── README.md（概览）
  ├── [目标国]_[产品]_市场调研报告.md（完整报告）
  ├── company_profiles/（企业档案）
  ├── competitor_matrix.md（对比矩阵）
  └── verification_notes.md（验证记录）

用户上传的文件在 uploads/ 目录下。`,
          maxTurns: 80,
          model: process.env.MODEL || "sonnet",
          permissionMode: "bypassPermissions",
          stderr: (data: string) => {
            fileLog("SDK.stderr", data.replace(/\n$/, ""));
          },
          env: {
            ...process.env,
            ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY,
            ANTHROPIC_BASE_URL: process.env.ANTHROPIC_BASE_URL,
          },
        },
      });

      this.outputIterator = stream[Symbol.asyncIterator]();
    } catch (e) {
      fileLog("Agent", "FAILED to start:", e);
      this.started = false;
    }
  }

  sendMessage(content: string) {
    fileLog("UserMsg", content);
    this.ensureStarted();
    this.queue.push(content);
  }

  async *getOutputStream(): AsyncGenerator<SDKMessage> {
    while (!this.outputIterator) {
      await new Promise((r) => setTimeout(r, 50));
    }

    while (true) {
      try {
        const { value, done } = await this.outputIterator.next();
        if (done) break;
        if (value?.type === "system" && value?.subtype === "init") {
          this.sdkSessionId = value.session_id ?? null;
          fileLog("Agent", "Session init:", this.sdkSessionId);
        } else {
          this.logSDKMessage(value);
        }
        yield value;
      } catch (e) {
        fileLog("Agent", "Stream error:", e);
        break;
      }
    }
  }

  private logSDKMessage(msg: SDKMessage) {
    if (msg.type === "assistant" && msg.message) {
      for (const block of msg.message.content) {
        if (block.type === "text" && block.text) {
          fileLog("AI", block.text.substring(0, 200));
        }
        if (block.type === "tool_use") {
          fileLog("ToolCall", block.name, JSON.stringify(block.input));
        }
      }
    }
    if (msg.type === "result") {
      fileLog("Result", msg.subtype || "", "cost:", msg.total_cost_usd, "duration:", msg.duration_ms + "ms");
    }
  }

  close() {
    this.queue.close();
  }
}

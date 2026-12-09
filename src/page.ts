/**
 * Workers AI 插件管理页（单 HTML，运行在管理面板 sandbox iframe 中）。
 *
 * 严格遵循 QFlareBot 插件页面规范：
 * - 引入 /tokens.css（跟随面板主题与设计 token）与 /bridge.js（桥接鉴权与状态同步）
 * - 正常文档流，不套外层固定高度滚动容器
 * - 禁止向 innerHTML 拼任何字符串，所有动态节点全部通过 DOM API + textContent 构建
 * - 禁止调用 window.confirm / alert / prompt（sandbox iframe 无 allow-modals），统一使用页内 <dialog>
 */
export const PAGE_HTML = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Workers AI</title>
<link rel="stylesheet" href="/tokens.css" />
<style>
  *, *::before, *::after { box-sizing: border-box; }
  .wrap { max-width: 980px; margin: 0 auto; padding: var(--qb-space-4); display: grid; gap: var(--qb-space-4); }
  .header { display: flex; align-items: flex-start; justify-content: space-between; gap: var(--qb-space-3); flex-wrap: wrap; }
  .title-group h1 { font-size: var(--qb-text-xl); font-weight: 650; margin: 0 0 var(--qb-space-1); letter-spacing: -0.01em; }
  .title-group p { margin: 0; font-size: var(--qb-text-sm); color: var(--qb-fg-muted); }
  .badges { display: flex; align-items: center; gap: var(--qb-space-2); flex-wrap: wrap; }

  .pill {
    display: inline-flex; align-items: center; gap: 6px;
    padding: 3px 10px; border-radius: var(--qb-radius-full);
    font-size: var(--qb-text-xs); font-weight: 500;
    background: var(--qb-surface-muted); color: var(--qb-fg-muted);
    border: 1px solid var(--qb-border);
  }
  .pill--ok { background: var(--qb-success-bg); color: var(--qb-success); border-color: transparent; }
  .pill--warn { background: var(--qb-warning-bg); color: var(--qb-warning); border-color: transparent; }
  .pill--bad { background: var(--qb-danger-bg); color: var(--qb-danger); border-color: transparent; }
  .pill--accent { background: var(--qb-primary); color: var(--qb-on-primary); border-color: transparent; }
  .dot { width: 7px; height: 7px; border-radius: 50%; background: currentColor; display: inline-block; }

  .tabs {
    display: flex; gap: var(--qb-space-2); flex-wrap: wrap;
    border-bottom: 1px solid var(--qb-border); padding-bottom: var(--qb-space-2);
  }
  .tab-btn {
    height: var(--qb-control-height); padding: 0 var(--qb-space-4);
    border-radius: var(--qb-radius-full); border: 1px solid transparent;
    background: transparent; color: var(--qb-fg-muted); font: inherit; font-weight: 500;
    cursor: pointer; transition: background-color var(--qb-duration) var(--qb-ease), color var(--qb-duration) var(--qb-ease);
  }
  .tab-btn:hover { background: var(--qb-surface-muted); color: var(--qb-fg); }
  .tab-btn.active { background: var(--qb-primary); color: var(--qb-on-primary); }

  .section { display: grid; gap: var(--qb-space-4); }
  .hidden { display: none !important; }

  .notice {
    display: flex; align-items: center; justify-content: space-between; gap: var(--qb-space-3); flex-wrap: wrap;
    padding: var(--qb-space-3) var(--qb-space-4); border-radius: var(--qb-radius);
    background: var(--qb-surface-muted); border: 1px solid var(--qb-border);
    font-size: var(--qb-text-sm); color: var(--qb-fg-muted);
  }
  .notice--warn { background: var(--qb-warning-bg); color: var(--qb-warning); border-color: transparent; }
  .notice--bad { background: var(--qb-danger-bg); color: var(--qb-danger); border-color: transparent; }
  .notice--accent { background: var(--qb-surface-muted); border-color: var(--qb-accent); color: var(--qb-fg); }

  .stat-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(145px, 1fr)); gap: var(--qb-space-3); }
  .stat-tile {
    padding: var(--qb-space-3); border-radius: var(--qb-radius);
    background: var(--qb-surface-muted); border: 1px solid var(--qb-border);
    display: grid; gap: 4px;
  }
  .stat-tile__cat { font-size: var(--qb-text-xs); color: var(--qb-fg-muted); }
  .stat-tile__count { font-size: var(--qb-text-lg); font-weight: 650; }
  .stat-tile__def { font-size: var(--qb-text-xs); font-family: var(--qb-font-mono); color: var(--qb-fg-subtle); word-break: break-all; }

  .card-head { display: flex; align-items: center; justify-content: space-between; gap: var(--qb-space-3); flex-wrap: wrap; margin-bottom: var(--qb-space-3); }
  .card-title { font-size: var(--qb-text-base); font-weight: 600; margin: 0; }
  .card-sub { font-size: var(--qb-text-xs); color: var(--qb-fg-muted); margin: 2px 0 0; }

  .subtabs { display: flex; gap: var(--qb-space-2); flex-wrap: wrap; margin-bottom: var(--qb-space-3); }
  .chip {
    height: 28px; padding: 0 12px; border-radius: var(--qb-radius-full);
    border: 1px solid var(--qb-border-strong); background: var(--qb-surface);
    color: var(--qb-fg-muted); font-size: var(--qb-text-xs); font-weight: 500;
    cursor: pointer; transition: background-color var(--qb-duration) var(--qb-ease), border-color var(--qb-duration) var(--qb-ease);
  }
  .chip:hover { color: var(--qb-fg); border-color: var(--qb-accent); }
  .chip.active { background: var(--qb-primary); color: var(--qb-on-primary); border-color: transparent; }

  .segmented {
    display: inline-flex; align-items: center; gap: 4px;
    padding: 3px; border-radius: var(--qb-radius-full);
    background: var(--qb-surface-muted); border: 1px solid var(--qb-border);
  }
  .segmented .chip { height: 26px; border-color: transparent; background: transparent; }
  .segmented .chip.active { background: var(--qb-primary); color: var(--qb-on-primary); }

  .form-grid { display: grid; gap: var(--qb-space-3); }
  .row-2 { display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: var(--qb-space-3); }
  .field { display: grid; gap: 6px; }
  .field label { font-size: var(--qb-text-xs); font-weight: 500; color: var(--qb-fg-muted); }
  .field .qb-input, .field select, .field textarea { width: 100%; }
  select.qb-input { padding-right: var(--qb-space-4); cursor: pointer; }
  textarea.qb-input { height: auto; min-height: 76px; padding: var(--qb-space-2) var(--qb-space-3); resize: vertical; line-height: 1.5; }
  textarea.mono-input { font-family: var(--qb-font-mono); font-size: var(--qb-text-xs); }

  .actions { display: flex; align-items: center; gap: var(--qb-space-2); flex-wrap: wrap; }
  .qb-btn--danger { background: var(--qb-danger-bg); color: var(--qb-danger); }
  .qb-btn--danger:hover { filter: brightness(0.96); }
  .qb-btn--sm { height: 28px; padding: 0 12px; font-size: var(--qb-text-xs); }
  .qb-btn:disabled { opacity: 0.55; cursor: not-allowed; }

  .result-box {
    margin-top: var(--qb-space-3); padding: var(--qb-space-3);
    border-radius: var(--qb-radius); background: var(--qb-surface-muted);
    border: 1px solid var(--qb-border); display: grid; gap: var(--qb-space-2);
  }
  .result-meta { font-size: var(--qb-text-xs); color: var(--qb-fg-muted); font-family: var(--qb-font-mono); }
  .result-text { white-space: pre-wrap; word-break: break-word; margin: 0; font-size: var(--qb-text-sm); line-height: 1.6; }
  .result-reason {
    padding: var(--qb-space-2) var(--qb-space-3); border-left: 3px solid var(--qb-border-strong);
    background: var(--qb-surface); border-radius: var(--qb-radius-sm);
    font-size: var(--qb-text-xs); color: var(--qb-fg-muted); white-space: pre-wrap;
  }
  .result-img { max-width: 100%; max-height: 460px; width: auto; border-radius: var(--qb-radius); border: 1px solid var(--qb-border); display: block; }
  .result-audio { width: 100%; }

  .model-list { display: grid; gap: var(--qb-space-2); }
  .model-row {
    padding: var(--qb-space-3); border-radius: var(--qb-radius);
    background: var(--qb-surface-muted); border: 1px solid var(--qb-border);
    display: flex; align-items: flex-start; justify-content: space-between; gap: var(--qb-space-3); flex-wrap: wrap;
    transition: border-color var(--qb-duration) var(--qb-ease);
  }
  .model-row.is-enabled {
    background: var(--qb-surface); border-color: var(--qb-accent);
  }
  .model-row.is-deprecated { border-color: var(--qb-warning); }
  .model-info { display: grid; gap: 4px; min-width: 240px; flex: 1; }
  .model-top { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
  .model-name { font-weight: 600; font-size: var(--qb-text-sm); }
  .model-id { font-family: var(--qb-font-mono); font-size: var(--qb-text-xs); color: var(--qb-fg-muted); word-break: break-all; }
  .model-desc { font-size: var(--qb-text-xs); color: var(--qb-fg-muted); margin: 2px 0 0; line-height: 1.45; }
  .model-controls { display: flex; align-items: center; gap: var(--qb-space-2); flex-wrap: wrap; }
  .toggle-wrap {
    display: inline-flex; align-items: center; gap: 6px;
    font-size: var(--qb-text-xs); color: var(--qb-fg-muted); cursor: pointer; user-select: none;
  }

  .catalog-toolbar {
    display: flex; align-items: center; gap: var(--qb-space-2); flex-wrap: wrap;
    margin-bottom: var(--qb-space-3);
  }
  .catalog-toolbar .qb-input { flex: 1; min-width: 200px; }
  .check-inline {
    display: inline-flex; align-items: center; gap: 6px;
    font-size: var(--qb-text-xs); color: var(--qb-fg-muted); cursor: pointer; user-select: none;
  }
  .cap-checks { display: flex; align-items: center; gap: var(--qb-space-3); flex-wrap: wrap; padding: 4px 0; }
  .section-divider {
    font-size: var(--qb-text-xs); font-weight: 600; color: var(--qb-fg-muted);
    margin: var(--qb-space-2) 0 0; padding-top: var(--qb-space-2); border-top: 1px dashed var(--qb-border);
  }

  .switch-row {
    display: flex; align-items: center; justify-content: space-between; gap: var(--qb-space-3);
    padding: var(--qb-space-3); border-radius: var(--qb-radius);
    background: var(--qb-surface-muted); border: 1px solid var(--qb-border);
  }
  .switch-row__title { font-size: var(--qb-text-sm); font-weight: 550; }
  .switch-row__desc { font-size: var(--qb-text-xs); color: var(--qb-fg-muted); margin-top: 2px; }
  input[type='checkbox'].toggle {
    width: 18px; height: 18px; accent-color: var(--qb-accent); cursor: pointer; flex-shrink: 0;
  }

  .editor-panel {
    padding: var(--qb-space-4); border-radius: var(--qb-radius);
    background: var(--qb-surface-muted); border: 1px solid var(--qb-accent);
    display: grid; gap: var(--qb-space-3); margin-bottom: var(--qb-space-3);
  }

  .code-block {
    margin: 0; padding: var(--qb-space-3); border-radius: var(--qb-radius);
    background: var(--qb-input); border: 1px solid var(--qb-border);
    font-family: var(--qb-font-mono); font-size: var(--qb-text-xs); line-height: 1.55;
    overflow-x: auto; white-space: pre;
  }
  .snippet-item { display: grid; gap: var(--qb-space-2); }
  .snippet-head { display: flex; align-items: center; justify-content: space-between; gap: var(--qb-space-2); }
  .snippet-head strong { font-size: var(--qb-text-sm); }

  .save-bar {
    display: flex; align-items: center; justify-content: space-between; gap: var(--qb-space-2); flex-wrap: wrap;
    padding: var(--qb-space-3) var(--qb-space-4); border-radius: var(--qb-radius-lg);
    background: var(--qb-surface); border: 1px solid var(--qb-border-strong); box-shadow: var(--qb-shadow);
  }
  .ext-link { color: var(--qb-accent); text-decoration: none; font-weight: 500; }
  .ext-link:hover { text-decoration: underline; }

  dialog.confirm-dialog {
    padding: 0; border: 1px solid var(--qb-border-strong); border-radius: var(--qb-radius-lg);
    background: var(--qb-surface); color: var(--qb-fg); box-shadow: var(--qb-shadow);
    max-width: 420px; width: calc(100% - 32px);
  }
  dialog.confirm-dialog::backdrop {
    background: rgba(0, 0, 0, 0.45);
  }
  .confirm-dialog__body {
    padding: var(--qb-space-4); display: grid; gap: var(--qb-space-3);
  }
  .confirm-dialog__title { margin: 0; font-size: var(--qb-text-base); font-weight: 650; }
  .confirm-dialog__msg { margin: 0; font-size: var(--qb-text-sm); color: var(--qb-fg-muted); line-height: 1.55; }
  .confirm-dialog__actions { display: flex; justify-content: flex-end; gap: var(--qb-space-2); }
</style>
</head>
<body class="qb-page">
  <div class="wrap">
    <div class="header">
      <div class="title-group">
        <h1>Workers AI</h1>
        <p>Cloudflare Workers AI 统一集成底座：实时发现官方模型目录、按需启用并持久化，对外导出 workers-ai 服务。</p>
      </div>
      <div class="badges" id="headerBadges"></div>
    </div>

    <div id="globalAlert" class="notice hidden"></div>

    <div class="tabs" role="tablist" aria-label="Workers AI 页面切换">
      <button type="button" class="tab-btn active" data-tab="overview">概览与测试</button>
      <button type="button" class="tab-btn" data-tab="models">模型目录</button>
      <button type="button" class="tab-btn" data-tab="settings">设置与接入</button>
    </div>

    <div id="saveBar" class="save-bar hidden">
      <span class="pill pill--warn"><span class="dot"></span>有未保存的更改（批量保存仅写入 1 次 KV）</span>
      <div class="actions">
        <button type="button" id="discardBtn" class="qb-btn qb-btn--sm">撤销修改</button>
        <button type="button" id="saveBtn" class="qb-btn qb-btn--primary qb-btn--sm">保存配置</button>
      </div>
    </div>

    <!-- Tab 1: 概览与测试 -->
    <section id="tab-overview" class="section">
      <div class="qb-card">
        <div class="card-head">
          <div>
            <h2 class="card-title">运行状态与模型概览</h2>
            <p class="card-sub">按类别查看当前已启用模型数量与默认别名。</p>
          </div>
          <button type="button" id="refreshBtn" class="qb-btn qb-btn--sm">刷新状态</button>
        </div>
        <div id="overviewEmptyBanner" class="notice notice--accent hidden" style="margin-bottom: var(--qb-space-3)"></div>
        <div class="notice" style="margin-bottom: var(--qb-space-3)">
          <span>免费额度说明：Cloudflare Workers AI 免费套餐提供每日 <strong>10,000 Neurons</strong>，全机器人各插件共用。建议高并发场景优先选用轻量模型（如 Llama 3.1 8B / FLUX.1 schnell）。</span>
          <a class="ext-link" href="https://developers.cloudflare.com/workers-ai/platform/pricing/" target="_blank" rel="noopener">查看定价文档</a>
        </div>
        <div class="stat-grid" id="statGrid"></div>
      </div>

      <div class="qb-card">
        <div class="card-head">
          <div>
            <h2 class="card-title">在线测试台</h2>
            <p class="card-sub">直接通过当前 Worker 的 ctx.ai 绑定测试已启用并保存的模型配置。</p>
          </div>
        </div>
        <div class="subtabs" id="testSubtabs">
          <button type="button" class="chip active" data-test="chat">对话测试</button>
          <button type="button" class="chip" data-test="image">生图预览</button>
          <button type="button" class="chip" data-test="tts">语音试听</button>
          <button type="button" class="chip" data-test="embed">向量测试</button>
        </div>

        <!-- Chat test -->
        <div id="test-chat" class="form-grid">
          <div id="chatEmptyHint" class="notice hidden"></div>
          <div class="row-2">
            <div class="field">
              <label for="chatModel">对话模型</label>
              <select id="chatModel" class="qb-input"></select>
            </div>
            <div class="field">
              <label for="chatMaxTokens">最大输出 Token</label>
              <input id="chatMaxTokens" class="qb-input" type="number" min="16" max="4096" value="256" />
            </div>
          </div>
          <div class="field">
            <label for="chatSystem">系统提示词（可选）</label>
            <input id="chatSystem" class="qb-input" type="text" placeholder="例如：请使用简明中文回答" />
          </div>
          <div class="field">
            <label for="chatPrompt">用户输入</label>
            <textarea id="chatPrompt" class="qb-input" placeholder="输入对话测试内容">用一句话介绍 Cloudflare Workers AI 的核心优势。</textarea>
          </div>
          <div class="actions">
            <button type="button" id="runChatBtn" class="qb-btn qb-btn--primary" disabled>发送测试</button>
            <span class="qb-muted" style="font-size: var(--qb-text-xs)" id="chatStatus"></span>
          </div>
          <div id="chatResult" class="result-box hidden"></div>
        </div>

        <!-- Image test -->
        <div id="test-image" class="form-grid hidden">
          <div id="imageEmptyHint" class="notice hidden"></div>
          <div class="row-2">
            <div class="field">
              <label for="imageModel">生图模型</label>
              <select id="imageModel" class="qb-input"></select>
            </div>
            <div class="field">
              <label for="imageSteps">采样步数（可选，FLUX.1 为 1–8）</label>
              <input id="imageSteps" class="qb-input" type="number" min="1" max="50" placeholder="使用模型默认值" />
            </div>
          </div>
          <div class="field">
            <label for="imagePrompt">画面提示词（建议英文效果更佳）</label>
            <textarea id="imagePrompt" class="qb-input">A cozy cyberpunk tea shop on a rainy evening, neon reflections, warm lighting, high detail</textarea>
          </div>
          <div class="field">
            <label for="imageNegPrompt">负面提示词（Leonardo Phoenix 等支持，可选）</label>
            <input id="imageNegPrompt" class="qb-input" type="text" placeholder="例如：blurry, low quality, watermark" />
          </div>
          <div class="actions">
            <button type="button" id="runImageBtn" class="qb-btn qb-btn--primary" disabled>生成图片</button>
            <span class="qb-muted" style="font-size: var(--qb-text-xs)" id="imageStatus"></span>
          </div>
          <div id="imageResult" class="result-box hidden"></div>
        </div>

        <!-- TTS test -->
        <div id="test-tts" class="form-grid hidden">
          <div id="ttsEmptyHint" class="notice hidden"></div>
          <div class="row-2">
            <div class="field">
              <label for="ttsModel">语音合成模型</label>
              <select id="ttsModel" class="qb-input"></select>
            </div>
            <div class="field">
              <label for="ttsLang">音色 / 语言（Aura 填音色如 luna / thalia / celeste，MeloTTS 填语言码如 zh / en）</label>
              <input id="ttsLang" class="qb-input" type="text" value="luna" placeholder="如 luna / thalia / apollo" />
            </div>
          </div>
          <div class="field">
            <label for="ttsText">合成文本</label>
            <textarea id="ttsText" class="qb-input">Hello, welcome to QFlareBot Workers AI text to speech.</textarea>
          </div>
          <div class="actions">
            <button type="button" id="runTtsBtn" class="qb-btn qb-btn--primary" disabled>合成试听</button>
            <span class="qb-muted" style="font-size: var(--qb-text-xs)" id="ttsStatus"></span>
          </div>
          <div id="ttsResult" class="result-box hidden"></div>
        </div>

        <!-- Embed test -->
        <div id="test-embed" class="form-grid hidden">
          <div id="embedEmptyHint" class="notice hidden"></div>
          <div class="field">
            <label for="embedModel">向量模型</label>
            <select id="embedModel" class="qb-input"></select>
          </div>
          <div class="field">
            <label for="embedText">输入文本（多行将作为数组批量向量化）</label>
            <textarea id="embedText" class="qb-input">QFlareBot 是一款运行在 Cloudflare Workers 上的 QQ 机器人框架。
Workers AI 提供全球边缘推理能力。</textarea>
          </div>
          <div class="actions">
            <button type="button" id="runEmbedBtn" class="qb-btn qb-btn--primary" disabled>生成向量</button>
            <span class="qb-muted" style="font-size: var(--qb-text-xs)" id="embedStatus"></span>
          </div>
          <div id="embedResult" class="result-box hidden"></div>
        </div>
      </div>
    </section>

    <!-- Tab 2: 统一模型目录 -->
    <section id="tab-models" class="section hidden">
      <div class="qb-card">
        <div class="card-head">
          <div>
            <h2 class="card-title">Cloudflare 官方模型目录</h2>
            <p class="card-sub">自动从 ctx.ai.models() 拉取全部官方模型，打开开关即可启用，保存后仅持久化已启用条目到 KV。</p>
          </div>
          <div class="actions">
            <button type="button" id="fetchCatalogBtn" class="qb-btn qb-btn--sm">刷新官方目录</button>
            <button type="button" id="addCustomBtn" class="qb-btn qb-btn--primary qb-btn--sm">+ 添加自定义模型</button>
            <button type="button" id="resetBtn" class="qb-btn qb-btn--danger qb-btn--sm">清空配置</button>
          </div>
        </div>

        <div id="modelEditor" class="editor-panel hidden">
          <div class="card-head" style="margin-bottom: 0">
            <strong id="editorTitle">添加自定义模型</strong>
            <button type="button" id="closeEditorBtn" class="qb-btn qb-btn--sm">取消</button>
          </div>
          <div class="row-2">
            <div class="field">
              <label for="edCategory">类别</label>
              <select id="edCategory" class="qb-input"></select>
            </div>
            <div class="field">
              <label for="edAdapter">协议适配器</label>
              <select id="edAdapter" class="qb-input"></select>
            </div>
          </div>
          <div class="row-2">
            <div class="field">
              <label for="edAlias">模型别名（全局唯一，字母数字开头）</label>
              <input id="edAlias" class="qb-input" type="text" placeholder="例如：my-llama" />
            </div>
            <div class="field">
              <label for="edLabel">显示名称</label>
              <input id="edLabel" class="qb-input" type="text" placeholder="例如：Llama 3.3 70B" />
            </div>
          </div>
          <div class="field">
            <label for="edModelId">Workers AI 模型 ID（@cf/... 或 @hf/...）</label>
            <input id="edModelId" class="qb-input qb-mono" type="text" placeholder="@cf/meta/llama-3.3-70b-instruct-fp8-fast" />
          </div>
          <div class="field">
            <label for="edDescription">说明（可选）</label>
            <input id="edDescription" class="qb-input" type="text" placeholder="简短描述用途或特点" />
          </div>
          <div class="field">
            <label>能力标签</label>
            <div id="edCapabilities" class="cap-checks"></div>
          </div>
          <div class="field">
            <label for="edParams">默认参数 JSON（可选，例如 {"max_tokens":1024}）</label>
            <textarea id="edParams" class="qb-input mono-input" placeholder="{}"></textarea>
          </div>
          <div class="actions">
            <button type="button" id="applyEditorBtn" class="qb-btn qb-btn--primary qb-btn--sm">应用到草稿</button>
            <span class="qb-muted" style="font-size: var(--qb-text-xs)" id="editorError"></span>
          </div>
        </div>

        <div id="catalogStatus" class="notice" style="margin-bottom: var(--qb-space-3)">
          正在准备加载 Cloudflare 官方模型目录…
        </div>

        <div class="subtabs" id="catFilterBar"></div>

        <div class="catalog-toolbar">
          <div class="segmented" role="group" aria-label="显示范围">
            <button type="button" id="scopeAllBtn" class="chip active" data-scope="all">全部官方模型</button>
            <button type="button" id="scopeEnabledBtn" class="chip" data-scope="enabled">仅看已启用 (0)</button>
          </div>
          <input id="catalogSearch" class="qb-input" type="text" placeholder="实时筛选模型 ID、别名、名称、描述或标签（如 llama / flux / gemma / vision）" />
          <label class="check-inline">
            <input type="checkbox" id="catalogHideExp" class="toggle" />
            <span>隐藏实验性 (Beta)</span>
          </label>
          <label class="check-inline">
            <input type="checkbox" id="catalogShowDep" class="toggle" />
            <span>显示已弃用</span>
          </label>
        </div>

        <div class="model-list" id="modelList"></div>
      </div>
    </section>

    <!-- Tab 3: 设置与接入 -->
    <section id="tab-settings" class="section hidden">
      <div class="qb-card">
        <div class="card-head">
          <div>
            <h2 class="card-title">全局运行设置</h2>
            <p class="card-sub">修改后点击顶部「保存配置」写入插件 KV。</p>
          </div>
        </div>
        <div class="form-grid">
          <div class="switch-row">
            <div>
              <div class="switch-row__title">启用 Workers AI 服务</div>
              <div class="switch-row__desc">关闭后所有对外服务调用将返回 disabled 错误，不影响在「模型目录」浏览与保存配置。</div>
            </div>
            <input type="checkbox" id="cfgEnabled" class="toggle" />
          </div>

          <div class="switch-row">
            <div>
              <div class="switch-row__title">允许透传未登记的模型 ID</div>
              <div class="switch-row__desc">开启后调用方可直接传入任意合法的 @cf/... 或 @hf/... 模型名；关闭后仅允许调用列表中已启用的模型。</div>
            </div>
            <input type="checkbox" id="cfgAllowArbitrary" class="toggle" />
          </div>

          <div class="field" style="max-width: 280px">
            <label for="cfgTimeout">默认单次调用超时（毫秒，1000–60000）</label>
            <input id="cfgTimeout" class="qb-input" type="number" min="1000" max="60000" step="1000" />
          </div>
        </div>
      </div>

      <div class="qb-card">
        <div class="card-head">
          <div>
            <h2 class="card-title">跨插件接入示例</h2>
            <p class="card-sub">任何插件只需声明可选或必需依赖，即可零重复封装地复用本插件提供的 workers-ai 服务。</p>
          </div>
        </div>
        <div class="form-grid" id="snippetsContainer"></div>
      </div>
    </section>
  </div>

  <!-- 页内确认弹窗（替代 sandbox 禁用的模态框） -->
  <dialog id="confirmDialog" class="confirm-dialog" aria-labelledby="confirmDialogTitle">
    <div class="confirm-dialog__body">
      <h3 id="confirmDialogTitle" class="confirm-dialog__title">确认操作</h3>
      <p id="confirmDialogMsg" class="confirm-dialog__msg"></p>
      <div class="confirm-dialog__actions">
        <button type="button" id="confirmCancelBtn" class="qb-btn qb-btn--sm">取消</button>
        <button type="button" id="confirmOkBtn" class="qb-btn qb-btn--danger qb-btn--sm">确认</button>
      </div>
    </div>
  </dialog>

  <script type="module">
    import { createBridge } from '/bridge.js'

    const $ = (id) => document.getElementById(id)
    const CAT_ORDER = ['chat', 'image', 'image-edit', 'stt', 'tts', 'embedding']
    const CAP_LABELS = {
      text: '文本',
      vision: '视觉',
      tools: '工具调用',
      json: 'JSON 输出',
      reasoning: '推理',
      image: '文生图',
      'image-edit': '改图',
      inpainting: '局部重绘',
      stt: '语音识别',
      tts: '语音合成',
      embedding: '向量',
    }
    const ALLOWED_IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/avif'])
    const ALLOWED_AUDIO_MIMES = new Set([
      'audio/mpeg',
      'audio/mp3',
      'audio/wav',
      'audio/x-wav',
      'audio/ogg',
      'audio/opus',
      'audio/flac',
      'audio/aac',
      'audio/mp4',
      'audio/webm',
    ])
    const BASE64_PATTERN = /^[A-Za-z0-9+/]+=*$/

    let bridge
    let serverState = null
    let savedSnapshot = ''
    let draft = null
    let dirty = false
    let activeTab = 'overview'
    let activeTest = 'chat'
    let activeCategoryFilter = 'all'
    let activeScope = 'all'
    let editingIndex = -1
    let editorAdapterManual = false

    let catalogRawItems = []
    let catalogSlots = []
    let catalogUnmapped = []
    let catalogSlotMap = new Map()
    let catalogMetaByModelId = new Map()
    let catalogLoaded = false
    let catalogLoading = false
    let catalogError = ''
    let catalogRequestSeq = 0
    let stateSyncSeq = 0
    let stateMutating = false
    let stateLoadingCount = 0

    let lastAutoTtsValue = ''
    const autoFilledTtsValues = new Set()
    let confirmResolver = null

    function el(tag, attrs, children) {
      const node = document.createElement(tag)
      if (attrs) {
        for (const [k, v] of Object.entries(attrs)) {
          if (v === undefined || v === null || v === false) continue
          if (k === 'className') node.className = String(v)
          else if (k === 'textContent') node.textContent = String(v)
          else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2).toLowerCase(), v)
          else if (typeof v === 'boolean') node.setAttribute(k, '')
          else node.setAttribute(k, String(v))
        }
      }
      if (Array.isArray(children)) {
        for (const child of children) {
          if (child === undefined || child === null || child === false) continue
          node.appendChild(typeof child === 'string' ? document.createTextNode(child) : child)
        }
      }
      return node
    }

    function cloneConfig(cfg) {
      return JSON.parse(JSON.stringify(cfg))
    }

    function defaultCapabilitiesFor(category, adapter) {
      if (category === 'chat') return ['text']
      if (category === 'image') return ['image']
      if (category === 'image-edit') {
        return adapter === 'edit-inpainting' ? ['image-edit', 'inpainting'] : ['image-edit']
      }
      return [category]
    }

    function inferClientDefaultParams(category, adapter, modelId) {
      const lower = String(modelId || '').toLowerCase()
      if (category === 'chat') return { max_tokens: 1024 }
      if (adapter === 'image-flux') return { steps: 4 }
      if (adapter === 'image-flux2' || adapter === 'edit-flux2') return { width: 1024, height: 1024 }
      if (adapter === 'tts-aura') {
        return {
          speaker: lower.includes('aura-2-es') ? 'celeste' : 'luna',
          encoding: 'mp3',
        }
      }
      return undefined
    }

    function openConfirmDialog({ title, message, confirmLabel }) {
      const dlg = $('confirmDialog')
      $('confirmDialogTitle').textContent = title || '确认操作'
      $('confirmDialogMsg').textContent = message || ''
      $('confirmOkBtn').textContent = confirmLabel || '确认'

      if (confirmResolver) {
        const prev = confirmResolver
        confirmResolver = null
        prev(false)
      }

      return new Promise((resolve) => {
        confirmResolver = resolve
        if (typeof dlg.showModal === 'function') {
          if (!dlg.open) dlg.showModal()
        } else {
          dlg.setAttribute('open', '')
        }
      })
    }

    function finishConfirmDialog(accepted) {
      const resolve = confirmResolver
      confirmResolver = null
      const dlg = $('confirmDialog')
      if (typeof dlg.close === 'function' && dlg.open) {
        dlg.close()
      } else {
        dlg.removeAttribute('open')
      }
      if (resolve) {
        resolve(Boolean(accepted))
      }
    }

    function setDirtyState(nextDirty) {
      dirty = Boolean(nextDirty)
      $('saveBar').classList.toggle('hidden', !dirty)
      bridge?.setDirty?.(dirty)
    }

    function recomputeDirty() {
      if (!draft) return
      const current = JSON.stringify(draft)
      setDirtyState(current !== savedSnapshot)
    }

    function catLabel(cat) {
      return serverState?.categories?.[cat]?.shortLabel || cat
    }

    function catFullLabel(cat) {
      return serverState?.categories?.[cat]?.label || cat
    }

    function switchTab(tabName, categoryFilter) {
      activeTab = tabName
      document.querySelectorAll('.tab-btn').forEach((b) => {
        b.classList.toggle('active', b.dataset.tab === activeTab)
      })
      ;['overview', 'models', 'settings'].forEach((name) => {
        $('tab-' + name).classList.toggle('hidden', name !== activeTab)
      })
      if (tabName === 'models' && categoryFilter) {
        activeCategoryFilter = categoryFilter
        activeScope = 'all'
        $('catalogSearch').value = ''
        renderCatalogArea()
      }
    }

    function renderHeader() {
      if (!serverState) return
      const badges = $('headerBadges')
      const status = serverState.status
      const items = []
      items.push(
        el('span', { className: 'pill ' + (status.bound ? 'pill--ok' : 'pill--bad') }, [
          el('span', { className: 'dot' }),
          status.bound ? 'ctx.ai 已绑定' : '未绑定 AI',
        ]),
      )
      items.push(
        el('span', { className: 'pill ' + (status.enabled ? 'pill--accent' : 'pill--warn') }, [
          status.enabled ? '服务已启用' : '服务已停用',
        ]),
      )
      items.push(el('span', { className: 'pill' }, ['已启用 ' + status.totalEnabled + ' 个模型']))
      badges.replaceChildren(...items)

      const alert = $('globalAlert')
      if (!status.bound) {
        alert.className = 'notice notice--bad'
        alert.replaceChildren(
          el('span', {
            textContent:
              '当前 Worker 未检测到 Workers AI 绑定（ctx.ai 为空）。请确认机器人已升级至支持 SDK v7 的 QFlareBot 版本并在部署配置中启用 AI 绑定。',
          }),
        )
      } else if (serverState.corrupt) {
        alert.className = 'notice notice--warn'
        alert.replaceChildren(
          el('span', {
            textContent: 'KV 中存储的配置存在格式损坏，当前已回退为空默认配置。重新启用模型并保存即可修复。',
          }),
        )
      } else {
        alert.className = 'notice hidden'
        alert.replaceChildren()
      }
    }

    function renderOverviewStats() {
      if (!serverState) return
      const grid = $('statGrid')
      const status = serverState.status
      const emptyBanner = $('overviewEmptyBanner')

      if (status.totalEnabled === 0) {
        emptyBanner.className = 'notice notice--accent'
        emptyBanner.replaceChildren(
          el('span', {
            textContent: '当前尚未启用任何 Workers AI 模型。打开「模型目录」从 Cloudflare 官方实时目录挑选并启用所需模型，保存后即可在此测试或供其他插件（如 LLM 接口）调用。',
          }),
          el('button', {
            type: 'button',
            className: 'qb-btn qb-btn--primary qb-btn--sm',
            textContent: '前往模型目录挑选模型',
            onClick: () => switchTab('models', 'all'),
          }),
        )
      } else {
        emptyBanner.className = 'notice hidden'
        emptyBanner.replaceChildren()
      }

      const tiles = CAT_ORDER.map((cat) => {
        const count = status.enabledCount?.[cat] ?? 0
        const defAlias = status.defaults?.[cat] || '（未设默认）'
        return el('div', { className: 'stat-tile' }, [
          el('div', { className: 'stat-tile__cat', textContent: catFullLabel(cat) }),
          el('div', { className: 'stat-tile__count', textContent: count + ' 个可用' }),
          el('div', { className: 'stat-tile__def', textContent: '默认：' + defAlias }),
        ])
      })
      grid.replaceChildren(...tiles)
    }

    function populateModelSelect(selectId, category, emptyHintId, runBtnId) {
      const select = $(selectId)
      const prev = select.value
      const list = serverState?.modelsByCategory?.[category] || []
      const options = []
      if (list.length === 0) {
        options.push(el('option', { value: '', textContent: '（暂无已启用的' + catLabel(category) + '模型）' }))
      } else {
        for (const m of list) {
          const text = m.alias + (m.isDefault ? ' [默认]' : '') + ' — ' + m.label
          options.push(el('option', { value: m.alias, textContent: text }))
        }
      }
      select.replaceChildren(...options)
      if (prev && list.some((m) => m.alias === prev)) {
        select.value = prev
      } else {
        const def = list.find((m) => m.isDefault) || list[0]
        if (def) select.value = def.alias
      }

      const hintEl = $(emptyHintId)
      const runBtn = $(runBtnId)
      if (list.length === 0) {
        hintEl.className = 'notice notice--warn'
        hintEl.replaceChildren(
          el('span', {
            textContent: '尚未启用任何「' + catFullLabel(category) + '」模型，请先到「模型目录」启用并保存后再测试。',
          }),
          el('button', {
            type: 'button',
            className: 'qb-btn qb-btn--primary qb-btn--sm',
            textContent: '去启用' + catLabel(category) + '模型',
            onClick: () => switchTab('models', category),
          }),
        )
        runBtn.disabled = true
      } else {
        hintEl.className = 'notice hidden'
        hintEl.replaceChildren()
        runBtn.disabled = false
      }
    }

    const TTS_FAMILY_SPECS = {
      melotts: {
        defaultValue: 'zh',
        placeholder: '如 zh / en',
        validValues: new Set(['zh', 'en', 'es', 'fr', 'jp', 'kr']),
      },
      'aura-2-es': {
        defaultValue: 'celeste',
        placeholder: '如 celeste / sirio / diana',
        validValues: new Set([
          'sirio', 'nestor', 'carina', 'celeste', 'alvaro',
          'diana', 'aquila', 'selena', 'estrella', 'javier',
        ]),
      },
      'aura-2-en': {
        defaultValue: 'luna',
        placeholder: '如 luna / thalia / apollo',
        validValues: new Set([
          'amalthea', 'andromeda', 'apollo', 'arcas', 'aries', 'asteria', 'athena', 'atlas',
          'aurora', 'callista', 'cora', 'cordelia', 'delia', 'draco', 'electra', 'harmonia',
          'helena', 'hera', 'hermes', 'hyperion', 'iris', 'janus', 'juno', 'jupiter',
          'luna', 'mars', 'minerva', 'neptune', 'odysseus', 'ophelia', 'orion', 'orpheus',
          'pandora', 'phoebe', 'pluto', 'saturn', 'thalia', 'theia', 'vesta', 'zeus',
        ]),
      },
      'aura-1': {
        defaultValue: 'luna',
        placeholder: '如 luna / asteria / orion',
        validValues: new Set([
          'angus', 'asteria', 'arcas', 'orion', 'orpheus', 'athena',
          'luna', 'zeus', 'perseus', 'helios', 'hera', 'stella',
        ]),
      },
      'aura-generic': {
        defaultValue: 'luna',
        placeholder: '如 luna / thalia / apollo',
        validValues: null,
      },
    }

    function resolveTtsFamily(info) {
      if (info.adapter === 'tts-melotts') return 'melotts'
      const modelId = String(info.modelId || '').toLowerCase()
      if (modelId.includes('aura-2-es')) return 'aura-2-es'
      if (modelId.includes('aura-2-en')) return 'aura-2-en'
      if (modelId.includes('aura-1')) return 'aura-1'
      return 'aura-generic'
    }

    function collectKnownTtsDefaults() {
      const defaults = new Set(['zh', 'en', 'luna', 'celeste'])
      const sources = Array.isArray(serverState?.modelsByCategory?.tts)
        ? serverState.modelsByCategory.tts
        : []
      for (const item of sources) {
        if (typeof item?.defaultParams?.speaker === 'string' && item.defaultParams.speaker.trim()) {
          defaults.add(item.defaultParams.speaker.trim().toLowerCase())
        }
        if (typeof item?.defaultParams?.lang === 'string' && item.defaultParams.lang.trim()) {
          defaults.add(item.defaultParams.lang.trim().toLowerCase())
        }
      }
      return defaults
    }

    function isTtsValueCompatible(value, family, nextDefault) {
      const lower = value.toLowerCase()
      if (lower === nextDefault.toLowerCase()) return true
      const spec = TTS_FAMILY_SPECS[family]
      if (!spec) return true
      if (spec.validValues) {
        return spec.validValues.has(lower)
      }
      return !TTS_FAMILY_SPECS.melotts.validValues.has(lower)
    }

    function syncTtsInputsForSelectedModel() {
      const alias = $('ttsModel').value
      const info = (serverState?.modelsByCategory?.tts || []).find((m) => m.alias === alias)
      const input = $('ttsLang')
      if (!info) return
      const family = resolveTtsFamily(info)
      const spec = TTS_FAMILY_SPECS[family] || TTS_FAMILY_SPECS['aura-generic']
      const isMelo = family === 'melotts'
      const nextDefault = isMelo
        ? String(info.defaultParams?.lang || spec.defaultValue)
        : String(info.defaultParams?.speaker || spec.defaultValue)
      input.placeholder = spec.placeholder
      const currentVal = input.value.trim()
      const currentLower = currentVal.toLowerCase()
      const isAutoValue =
        !currentVal ||
        (lastAutoTtsValue !== '' && currentLower === lastAutoTtsValue.toLowerCase()) ||
        autoFilledTtsValues.has(currentLower) ||
        (lastAutoTtsValue === '' && collectKnownTtsDefaults().has(currentLower))
      const incompatible = currentVal !== '' && !isTtsValueCompatible(currentVal, family, nextDefault)
      if (isAutoValue || incompatible) {
        input.value = nextDefault
        lastAutoTtsValue = nextDefault
        autoFilledTtsValues.add(nextDefault.toLowerCase())
      }
    }

    function renderTestSelectors() {
      populateModelSelect('chatModel', 'chat', 'chatEmptyHint', 'runChatBtn')
      populateModelSelect('imageModel', 'image', 'imageEmptyHint', 'runImageBtn')
      populateModelSelect('ttsModel', 'tts', 'ttsEmptyHint', 'runTtsBtn')
      populateModelSelect('embedModel', 'embedding', 'embedEmptyHint', 'runEmbedBtn')
      syncTtsInputsForSelectedModel()
    }

    // ---------- 统一模型目录（实时官方目录 + 仅持久化已启用） ----------

    function deriveBaseAlias(modelId) {
      const lastSeg = String(modelId || '').split('/').pop() || 'model'
      const cleaned = lastSeg
        .toLowerCase()
        .replace(/[^a-z0-9._:-]+/g, '-')
        .replace(/^[^a-z0-9]+/, '')
        .replace(/-+$/, '')
      return (cleaned || 'model').slice(0, 40)
    }

    function deriveSecondaryAlias(baseAlias, targetCategory) {
      const suffix = targetCategory === 'image-edit' ? '-edit' : ('-' + targetCategory)
      const cleanBase = deriveBaseAlias(baseAlias)
      if (cleanBase.endsWith(suffix)) return cleanBase.slice(0, 40)
      const maxBaseLen = Math.max(1, 40 - suffix.length)
      const prefix = cleanBase.slice(0, maxBaseLen).replace(/-+$/, '') || 'model'
      return (prefix + suffix).slice(0, 40)
    }

    function makeUniqueAlias(preferred) {
      const base = deriveBaseAlias(preferred) || 'model'
      const used = new Set((draft?.models || []).map((m) => m.alias))
      if (!used.has(base)) return base
      for (let i = 2; i < 100; i += 1) {
        const suffix = '-' + i
        const prefix = base.slice(0, Math.max(1, 40 - suffix.length)).replace(/-+$/, '') || 'model'
        const candidate = (prefix + suffix).slice(0, 40)
        if (!used.has(candidate)) return candidate
      }
      return (base.slice(0, 31).replace(/-+$/, '') + '-' + Date.now().toString(36)).slice(0, 40)
    }

    function inferClientAdapter(category, modelId, recommended) {
      if (recommended && serverState?.categories?.[category]?.adapters?.includes(recommended)) {
        return recommended
      }
      const lower = String(modelId || '').toLowerCase()
      if (category === 'image') {
        if (lower.includes('flux-2')) return 'image-flux2'
        return lower.includes('flux') ? 'image-flux' : 'image-sdxl'
      }
      if (category === 'image-edit') {
        if (lower.includes('flux-2')) return 'edit-flux2'
        return lower.includes('inpaint') ? 'edit-inpainting' : 'edit-img2img'
      }
      if (category === 'stt') {
        if (lower.includes('nova')) return 'stt-deepgram'
        return lower.includes('turbo') || lower.includes('large-v3') ? 'stt-whisper-b64' : 'stt-whisper-bytes'
      }
      if (category === 'tts') {
        return lower.includes('melo') ? 'tts-melotts' : 'tts-aura'
      }
      if (category === 'embedding') {
        return 'embedding'
      }
      return serverState?.categories?.[category]?.defaultAdapter || 'chat'
    }

    function rebuildCatalogIndex(rawItems) {
      catalogRawItems = Array.isArray(rawItems) ? rawItems : []
      const slots = []
      const unmapped = []
      const slotMap = new Map()
      const metaMap = new Map()

      for (const item of catalogRawItems) {
        if (!item || typeof item.modelId !== 'string') continue
        metaMap.set(item.modelId, item)

        const primaryCat = item.category
        if (!primaryCat) {
          unmapped.push(item)
          continue
        }

        const primaryAdapter = inferClientAdapter(primaryCat, item.modelId, item.recommendedAdapter)
        const rawCaps = Array.isArray(item.capabilities) ? item.capabilities : []
        const primaryCaps = rawCaps.filter((c) => (primaryCat === 'image' ? c !== 'image-edit' : true))
        const primaryKey = primaryCat + ':' + item.modelId

        if (!slotMap.has(primaryKey)) {
          const slot = {
            key: primaryKey,
            category: primaryCat,
            modelId: item.modelId,
            label: String(item.name || item.modelId).slice(0, 80),
            description: typeof item.description === 'string' ? item.description : '',
            task: typeof item.task === 'string' ? item.task : '',
            adapter: primaryAdapter,
            suggestedAlias: item.suggestedAlias || deriveBaseAlias(item.modelId),
            capabilities: primaryCaps.length > 0 ? primaryCaps : defaultCapabilitiesFor(primaryCat, primaryAdapter),
            tags: Array.isArray(item.tags) ? item.tags : [],
            beta: Boolean(item.beta),
            deprecated: Boolean(item.deprecated),
            deprecationDate: typeof item.deprecationDate === 'string' ? item.deprecationDate : '',
            isExtra: false,
          }
          slots.push(slot)
          slotMap.set(primaryKey, slot)
        }

        const extraCats = Array.isArray(item.extraCategories) ? item.extraCategories : []
        for (const extraCat of extraCats) {
          const extraKey = extraCat + ':' + item.modelId
          if (slotMap.has(extraKey)) continue
          const extraAdapter = inferClientAdapter(extraCat, item.modelId)
          const suffixLabel = extraCat === 'image-edit' ? ' (改图)' : (' (' + catLabel(extraCat) + ')')
          const extraSlot = {
            key: extraKey,
            category: extraCat,
            modelId: item.modelId,
            label: (String(item.name || item.modelId) + suffixLabel).slice(0, 80),
            description: typeof item.description === 'string' ? item.description : '',
            task: typeof item.task === 'string' ? item.task : '',
            adapter: extraAdapter,
            suggestedAlias: deriveSecondaryAlias(item.suggestedAlias || deriveBaseAlias(item.modelId), extraCat),
            capabilities: defaultCapabilitiesFor(extraCat, extraAdapter),
            tags: Array.isArray(item.tags) ? item.tags : [],
            beta: Boolean(item.beta),
            deprecated: Boolean(item.deprecated),
            deprecationDate: typeof item.deprecationDate === 'string' ? item.deprecationDate : '',
            isExtra: true,
          }
          slots.push(extraSlot)
          slotMap.set(extraKey, extraSlot)
        }
      }

      const rank = (s) => (s.deprecated ? 2 : s.beta ? 1 : 0)
      slots.sort((a, b) => {
        const r = rank(a) - rank(b)
        if (r !== 0) return r
        const c = CAT_ORDER.indexOf(a.category) - CAT_ORDER.indexOf(b.category)
        if (c !== 0) return c
        return a.modelId.localeCompare(b.modelId)
      })

      catalogSlots = slots
      catalogUnmapped = unmapped
      catalogSlotMap = slotMap
      catalogMetaByModelId = metaMap
    }

    function ensureCategoryDefaultValid(cat) {
      if (!draft) return
      const currentDef = draft.defaults[cat]
      const stillValid = currentDef && draft.models.some((m) => m.category === cat && m.alias === currentDef && m.enabled)
      if (stillValid) return
      const fallback = draft.models.find((m) => m.category === cat && m.enabled)
      draft.defaults[cat] = fallback ? fallback.alias : ''
    }

    function enableCatalogSlot(slot) {
      if (!draft) return
      const limit = serverState?.limits?.maxModels || 64
      if (draft.models.length >= limit) {
        bridge.toast('已启用模型数量已达上限（' + limit + ' 个），请先关闭不用的模型', 'warning')
        renderCatalogArea()
        return
      }
      const alias = makeUniqueAlias(slot.suggestedAlias)
      const defaultParams = inferClientDefaultParams(slot.category, slot.adapter, slot.modelId)
      draft.models.push({
        alias,
        modelId: slot.modelId,
        category: slot.category,
        adapter: slot.adapter,
        label: slot.label,
        ...(slot.description ? { description: slot.description.slice(0, 200) } : {}),
        capabilities: [...slot.capabilities],
        ...(defaultParams ? { defaultParams } : {}),
        enabled: true,
        isPreset: false,
      })
      ensureCategoryDefaultValid(slot.category)
      recomputeDirty()
      renderCatalogArea()
    }

    function disableDraftModel(draftIdx) {
      if (!draft || draftIdx < 0 || draftIdx >= draft.models.length) return
      const removed = draft.models[draftIdx]
      draft.models.splice(draftIdx, 1)
      if (editingIndex === draftIdx) {
        closeEditor()
      } else if (editingIndex > draftIdx) {
        editingIndex -= 1
      }
      ensureCategoryDefaultValid(removed.category)
      recomputeDirty()
      renderCatalogArea()
    }

    function countBrowseableInCategory(cat, hideExp, showDep) {
      const enabledEntries = (draft?.models || []).filter((m) => cat === 'all' || m.category === cat)
      if (!catalogLoaded) return enabledEntries.length

      let total = 0
      const enabledByKey = new Map()
      for (const m of enabledEntries) {
        const key = m.category + ':' + m.modelId
        enabledByKey.set(key, (enabledByKey.get(key) || 0) + 1)
        if (!catalogSlotMap.has(key)) total += 1
      }

      for (const slot of catalogSlots) {
        if (cat !== 'all' && slot.category !== cat) continue
        const enabledCount = enabledByKey.get(slot.key) || 0
        if (enabledCount > 0) {
          total += enabledCount
        } else {
          if (slot.deprecated && !showDep) continue
          if (slot.beta && hideExp) continue
          total += 1
        }
      }
      return total
    }

    function renderCatalogStatus() {
      const statusEl = $('catalogStatus')
      if (catalogLoading) {
        statusEl.className = 'notice'
        statusEl.replaceChildren(
          el('span', { textContent: '正在向 Cloudflare Workers AI 实时拉取官方模型目录…（下方已启用模型可随时管理）' }),
        )
        return
      }
      if (catalogError) {
        statusEl.className = 'notice notice--warn'
        statusEl.replaceChildren(
          el('span', { textContent: '拉取官方模型目录失败：' + catalogError + '。你仍可管理下方已启用的模型或手动添加自定义模型。' }),
          el('button', {
            type: 'button',
            className: 'qb-btn qb-btn--sm',
            textContent: '重试',
            onClick: () => fetchOfficialCatalog(),
          }),
        )
        return
      }
      if (catalogLoaded) {
        const activeCount = catalogSlots.filter((s) => !s.deprecated).length
        const depCount = catalogSlots.filter((s) => s.deprecated).length
        const enabledDepCount = (draft?.models || []).filter((m) => {
          const slot = catalogSlotMap.get(m.category + ':' + m.modelId)
          const raw = catalogMetaByModelId.get(m.modelId)
          return Boolean(slot?.deprecated || raw?.deprecated)
        }).length
        const summary =
          '已同步官方目录：' +
          activeCount +
          ' 个现役模型条目' +
          (depCount > 0 ? '（另有 ' + depCount + ' 个已弃用）' : '') +
          '，当前已启用 ' +
          (draft?.models?.length || 0) +
          ' 个。' +
          (enabledDepCount > 0 ? ' 注意：有 ' + enabledDepCount + ' 个已启用模型被官方标记为已弃用。' : '')
        statusEl.className = enabledDepCount > 0 ? 'notice notice--warn' : 'notice'
        statusEl.replaceChildren(el('span', { textContent: summary }))
        return
      }
      statusEl.className = 'notice'
      statusEl.replaceChildren(el('span', { textContent: '点击「刷新官方目录」拉取 Cloudflare Workers AI 最新模型列表。' }))
    }

    function renderCategoryFilters() {
      if (!draft) return
      const bar = $('catFilterBar')
      const hideExp = $('catalogHideExp').checked
      const showDep = $('catalogShowDep').checked
      const showTotals = catalogLoaded && activeScope === 'all'

      const enabledAll = draft.models.length
      const totalAll = showTotals ? countBrowseableInCategory('all', hideExp, showDep) : enabledAll

      const items = [
        el('button', {
          type: 'button',
          className: 'chip' + (activeCategoryFilter === 'all' ? ' active' : ''),
          textContent: showTotals ? '全部 (' + enabledAll + '/' + totalAll + ')' : '全部 (' + enabledAll + ')',
          onClick: () => {
            activeCategoryFilter = 'all'
            renderCatalogArea()
          },
        }),
        ...CAT_ORDER.map((cat) => {
          const enabledCount = draft.models.filter((m) => m.category === cat).length
          const totalCount = showTotals ? countBrowseableInCategory(cat, hideExp, showDep) : enabledCount
          return el('button', {
            type: 'button',
            className: 'chip' + (activeCategoryFilter === cat ? ' active' : ''),
            textContent: showTotals
              ? catLabel(cat) + ' (' + enabledCount + '/' + totalCount + ')'
              : catLabel(cat) + ' (' + enabledCount + ')',
            onClick: () => {
              activeCategoryFilter = cat
              renderCatalogArea()
            },
          })
        }),
      ]
      bar.replaceChildren(...items)

      const allBtn = $('scopeAllBtn')
      const enabledBtn = $('scopeEnabledBtn')
      allBtn.classList.toggle('active', activeScope === 'all')
      enabledBtn.classList.toggle('active', activeScope === 'enabled')
      allBtn.textContent = catalogLoaded
        ? '全部官方模型 (' + countBrowseableInCategory('all', hideExp, showDep) + ')'
        : '全部官方模型'
      enabledBtn.textContent = '仅看已启用 (' + draft.models.length + ')'
    }

    function matchesSearchTokens(parts, tokens) {
      if (!tokens.length) return true
      const hay = parts.filter(Boolean).join(' ').toLowerCase()
      return tokens.every((tok) => hay.includes(tok))
    }

    function appendCapabilityBadges(badges, caps) {
      if (!Array.isArray(caps)) return
      for (const cap of caps) {
        if (cap === 'vision' || cap === 'tools' || cap === 'reasoning' || cap === 'json' || cap === 'inpainting') {
          badges.push(el('span', { className: 'pill', textContent: CAP_LABELS[cap] || cap }))
        }
      }
    }

    function buildEnabledModelRow(m, draftIdx, slot, rawMeta) {
      const isDef = draft.defaults[m.category] === m.alias && m.enabled
      const isDeprecated = Boolean(catalogLoaded && (slot?.deprecated || rawMeta?.deprecated))
      const deprecationDate = slot?.deprecationDate || rawMeta?.deprecationDate || ''
      const isBeta = Boolean(slot?.beta || rawMeta?.beta)
      const inOfficialCatalog = Boolean(slot || rawMeta)

      const toggle = el('input', {
        type: 'checkbox',
        className: 'toggle',
        title: '关闭后将从已启用列表移除',
      })
      toggle.checked = true
      toggle.addEventListener('change', () => {
        if (!toggle.checked) {
          disableDraftModel(draftIdx)
        }
      })

      const controls = [
        el('label', { className: 'toggle-wrap' }, [toggle, '启用']),
      ]
      if (!isDef) {
        controls.push(
          el('button', {
            type: 'button',
            className: 'qb-btn qb-btn--sm',
            textContent: '设为默认',
            onClick: () => {
              if (!draft) return
              draft.defaults[m.category] = m.alias
              recomputeDirty()
              renderCatalogArea()
            },
          }),
        )
      }
      controls.push(
        el('button', {
          type: 'button',
          className: 'qb-btn qb-btn--sm',
          textContent: '编辑',
          onClick: () => openEditor(draftIdx),
        }),
      )

      const badges = [
        el('span', { className: 'model-name', textContent: m.label }),
        el('span', { className: 'pill', textContent: catLabel(m.category) }),
        el('span', { className: 'pill pill--ok', textContent: '已启用' }),
        el('span', { className: 'pill', textContent: '别名: ' + m.alias }),
      ]
      if (isDef) badges.push(el('span', { className: 'pill pill--accent', textContent: '默认' }))
      if (isDeprecated) {
        badges.push(
          el('span', {
            className: 'pill pill--bad',
            textContent: deprecationDate ? '官方已弃用 (' + deprecationDate + ')' : '官方已弃用',
          }),
        )
      } else if (deprecationDate) {
        badges.push(el('span', { className: 'pill pill--warn', textContent: '计划下线: ' + deprecationDate }))
      }
      if (isBeta) badges.push(el('span', { className: 'pill pill--warn', textContent: 'Beta' }))
      if (catalogLoaded && !inOfficialCatalog) {
        badges.push(el('span', { className: 'pill', textContent: '自定义 / 未在官方目录中' }))
      }
      appendCapabilityBadges(badges, m.capabilities)

      const infoChildren = [
        el('div', { className: 'model-top' }, badges),
        el('div', { className: 'model-id', textContent: m.modelId + ' · 适配器: ' + m.adapter }),
      ]
      const desc = m.description || slot?.description || rawMeta?.description || ''
      if (desc) {
        infoChildren.push(el('div', { className: 'model-desc', textContent: desc }))
      }

      return el(
        'div',
        { className: 'model-row is-enabled' + (isDeprecated ? ' is-deprecated' : '') },
        [
          el('div', { className: 'model-info' }, infoChildren),
          el('div', { className: 'model-controls' }, controls),
        ],
      )
    }

    function buildAvailableCatalogRow(slot) {
      const toggle = el('input', {
        type: 'checkbox',
        className: 'toggle',
        title: '开启后加入已启用草稿',
      })
      toggle.checked = false
      toggle.addEventListener('change', () => {
        if (toggle.checked) {
          enableCatalogSlot(slot)
        }
      })

      const badges = [
        el('span', { className: 'model-name', textContent: slot.label }),
        el('span', { className: 'pill', textContent: catLabel(slot.category) }),
      ]
      if (slot.deprecated) {
        badges.push(
          el('span', {
            className: 'pill pill--bad',
            textContent: slot.deprecationDate ? '官方已弃用 (' + slot.deprecationDate + ')' : '官方已弃用',
          }),
        )
      } else if (slot.deprecationDate) {
        badges.push(el('span', { className: 'pill pill--warn', textContent: '计划下线: ' + slot.deprecationDate }))
      }
      if (slot.beta) badges.push(el('span', { className: 'pill pill--warn', textContent: 'Beta' }))
      appendCapabilityBadges(badges, slot.capabilities)

      const infoChildren = [
        el('div', { className: 'model-top' }, badges),
        el('div', {
          className: 'model-id',
          textContent: slot.modelId + ' · 适配器: ' + slot.adapter + ' · 建议别名: ' + slot.suggestedAlias,
        }),
      ]
      if (slot.description) {
        infoChildren.push(el('div', { className: 'model-desc', textContent: slot.description }))
      }

      return el('div', { className: 'model-row' + (slot.deprecated ? ' is-deprecated' : '') }, [
        el('div', { className: 'model-info' }, infoChildren),
        el('div', { className: 'model-controls' }, [
          el('label', { className: 'toggle-wrap' }, [toggle, '未启用']),
        ]),
      ])
    }

    function buildUnmappedCatalogRow(item) {
      const isWs = item.properties?.websocket_only === 'true'
      const badges = [
        el('span', { className: 'model-name', textContent: item.modelId }),
      ]
      if (item.task) badges.push(el('span', { className: 'pill', textContent: item.task }))
      if (item.beta) badges.push(el('span', { className: 'pill pill--warn', textContent: 'Beta' }))
      if (item.deprecated) badges.push(el('span', { className: 'pill pill--bad', textContent: '官方已弃用' }))

      const infoChildren = [el('div', { className: 'model-top' }, badges)]
      if (item.description) {
        infoChildren.push(el('div', { className: 'model-desc', textContent: item.description }))
      }
      return el('div', { className: 'model-row' }, [
        el('div', { className: 'model-info' }, infoChildren),
        el('div', { className: 'model-controls' }, [
          el('span', {
            className: 'pill' + (isWs ? ' pill--warn' : ''),
            textContent: isWs ? '仅支持 WebSocket' : '可通过 raw() 调用',
          }),
        ]),
      ])
    }

    function renderModelList() {
      if (!draft) return
      const container = $('modelList')
      const searchText = $('catalogSearch').value.trim()
      const searchTokens = searchText ? searchText.toLowerCase().split(/\\s+/).filter(Boolean) : []
      const hideExp = $('catalogHideExp').checked
      const showDep = $('catalogShowDep').checked

      const rows = []

      if (activeScope === 'enabled' || !catalogLoaded) {
        draft.models.forEach((m, idx) => {
          if (activeCategoryFilter !== 'all' && m.category !== activeCategoryFilter) return
          const slot = catalogSlotMap.get(m.category + ':' + m.modelId)
          const rawMeta = catalogMetaByModelId.get(m.modelId)
          if (
            !matchesSearchTokens(
              [
                m.alias,
                m.modelId,
                m.label,
                m.description,
                slot?.label,
                slot?.description,
                slot?.task,
                rawMeta?.description,
                rawMeta?.task,
                m.adapter,
                catLabel(m.category),
                ...(m.capabilities || []),
                ...(slot?.tags || rawMeta?.tags || []),
              ],
              searchTokens,
            )
          ) {
            return
          }
          rows.push(buildEnabledModelRow(m, idx, slot, rawMeta))
        })

        if (rows.length === 0) {
          if (draft.models.length === 0 && catalogLoading) {
            rows.push(
              el('div', {
                className: 'notice',
                textContent: '当前尚未启用任何模型，正在加载 Cloudflare 官方目录…',
              }),
            )
          } else if (draft.models.length === 0 && activeScope === 'enabled' && catalogLoaded) {
            rows.push(
              el('div', { className: 'notice' }, [
                el('span', { textContent: '当前尚未启用任何模型，请切换到「全部官方模型」勾选启用。' }),
                el('button', {
                  type: 'button',
                  className: 'qb-btn qb-btn--primary qb-btn--sm',
                  textContent: '浏览全部官方模型',
                  onClick: () => {
                    activeScope = 'all'
                    renderCatalogArea()
                  },
                }),
              ]),
            )
          } else {
            rows.push(
              el('div', {
                className: 'notice',
                textContent:
                  draft.models.length === 0
                    ? '当前尚未启用任何模型，可点击「刷新官方目录」拉取官方模型或点击「+ 添加自定义模型」。'
                    : '当前筛选条件下暂无已启用的模型。',
              }),
            )
          }
        }
        container.replaceChildren(...rows)
        return
      }

      // activeScope === 'all' && catalogLoaded
      const enabledIndexByKey = new Map()
      const enabledModelIds = new Set()
      draft.models.forEach((m, idx) => {
        enabledModelIds.add(m.modelId)
        const key = m.category + ':' + m.modelId
        const list = enabledIndexByKey.get(key)
        if (list) list.push({ m, idx })
        else enabledIndexByKey.set(key, [{ m, idx }])
      })

      // 1) 自定义 / 未在官方目录中的已启用模型优先置顶展示
      draft.models.forEach((m, idx) => {
        if (activeCategoryFilter !== 'all' && m.category !== activeCategoryFilter) return
        const key = m.category + ':' + m.modelId
        if (catalogSlotMap.has(key)) return
        const rawMeta = catalogMetaByModelId.get(m.modelId)
        if (
          !matchesSearchTokens(
            [
              m.alias,
              m.modelId,
              m.label,
              m.description,
              rawMeta?.description,
              rawMeta?.task,
              m.adapter,
              catLabel(m.category),
              ...(m.capabilities || []),
              ...(rawMeta?.tags || []),
            ],
            searchTokens,
          )
        ) {
          return
        }
        rows.push(buildEnabledModelRow(m, idx, undefined, rawMeta))
      })

      // 2) 官方目录（含 FLUX.2 等多能力拆分）与已启用状态合并
      for (const slot of catalogSlots) {
        if (activeCategoryFilter !== 'all' && slot.category !== activeCategoryFilter) continue
        const matched = enabledIndexByKey.get(slot.key)
        if (matched && matched.length > 0) {
          for (const { m, idx } of matched) {
            if (
              !matchesSearchTokens(
                [
                  m.alias,
                  m.modelId,
                  m.label,
                  m.description,
                  m.adapter,
                  slot.label,
                  slot.description,
                  slot.task,
                  catLabel(slot.category),
                  ...(m.capabilities || []),
                  ...slot.tags,
                ],
                searchTokens,
              )
            ) {
              continue
            }
            rows.push(buildEnabledModelRow(m, idx, slot, catalogMetaByModelId.get(slot.modelId)))
          }
          continue
        }

        if (slot.deprecated && !showDep) continue
        if (slot.beta && hideExp) continue
        if (
          !matchesSearchTokens(
            [
              slot.modelId,
              slot.label,
              slot.suggestedAlias,
              slot.description,
              slot.adapter,
              slot.task,
              catLabel(slot.category),
              ...slot.capabilities,
              ...slot.tags,
            ],
            searchTokens,
          )
        ) {
          continue
        }
        rows.push(buildAvailableCatalogRow(slot))
      }

      // 3) 搜索时补充展示未归入 6 大类别的官方模型（如 WebSocket-only 或 raw() 模型）
      if (activeCategoryFilter === 'all' && searchTokens.length > 0 && catalogUnmapped.length > 0) {
        const matchedUnmapped = catalogUnmapped.filter((item) => {
          if (enabledModelIds.has(item.modelId)) return false
          if (item.deprecated && !showDep) return false
          if (item.beta && hideExp) return false
          return matchesSearchTokens(
            [item.modelId, item.name, item.description, item.task, ...(item.tags || [])],
            searchTokens,
          )
        })
        if (matchedUnmapped.length > 0) {
          rows.push(
            el('div', {
              className: 'section-divider',
              textContent: '其他匹配的官方模型（非 6 类适配器模型，可通过 raw() 调用或仅支持 WebSocket）',
            }),
          )
          for (const item of matchedUnmapped) {
            rows.push(buildUnmappedCatalogRow(item))
          }
        }
      }

      if (rows.length === 0) {
        rows.push(
          el('div', {
            className: 'notice',
            textContent: '当前筛选条件下未匹配到模型，可调整关键词或筛选项，或点击「+ 添加自定义模型」。',
          }),
        )
      }
      container.replaceChildren(...rows)
    }

    function renderCatalogArea() {
      if (!draft) return
      renderCatalogStatus()
      renderCategoryFilters()
      renderModelList()
    }

    async function fetchOfficialCatalog() {
      if (!draft || !serverState) {
        bridge.toast('状态尚未加载，请先点击「刷新状态」重试', 'warning')
        return
      }
      const seq = ++catalogRequestSeq
      const btn = $('fetchCatalogBtn')
      btn.disabled = true
      catalogLoading = true
      catalogError = ''
      renderCatalogArea()

      try {
        // 一次拉取含已弃用标记的完整目录，客户端按「显示已弃用」开关过滤，同时可标记已启用模型的弃用告警
        const res = await bridge.fetch('/api/catalog?includeDeprecated=true')
        if (seq !== catalogRequestSeq) return
        const data = await res.json().catch(() => null)
        if (seq !== catalogRequestSeq) return
        if (!res.ok || !data || !data.ok) {
          catalogError = (data && data.error) || ('HTTP ' + res.status)
          return
        }
        rebuildCatalogIndex(Array.isArray(data.models) ? data.models : [])
        catalogLoaded = true
        catalogError = ''
      } catch (err) {
        if (seq !== catalogRequestSeq) return
        catalogError = err instanceof Error ? err.message : String(err)
      } finally {
        if (seq === catalogRequestSeq) {
          catalogLoading = false
          btn.disabled = false
          renderCatalogArea()
        }
      }
    }

    // ---------- 模型编辑器 ----------

    function populateEditorAdapters(category, selectedAdapter) {
      const adapters = serverState?.categories?.[category]?.adapters || ['chat']
      const opts = adapters.map((ad) =>
        el('option', { value: ad, textContent: ad + ' — ' + (serverState?.adapters?.[ad] || ad) }),
      )
      $('edAdapter').replaceChildren(...opts)
      $('edAdapter').value = adapters.includes(selectedAdapter) ? selectedAdapter : adapters[0]
    }

    function renderEditorCapabilities(category, selectedCaps) {
      const container = $('edCapabilities')
      const available =
        serverState?.categories?.[category]?.capabilities || defaultCapabilitiesFor(category, $('edAdapter').value)
      const selected = new Set(Array.isArray(selectedCaps) ? selectedCaps : [])
      const items = available.map((cap) => {
        const box = el('input', { type: 'checkbox', className: 'toggle' })
        box.value = cap
        box.checked = selected.has(cap)
        return el('label', { className: 'check-inline' }, [box, CAP_LABELS[cap] || cap])
      })
      container.replaceChildren(...items)
    }

    function readEditorCapabilities(category, adapter) {
      const boxes = $('edCapabilities').querySelectorAll('input[type="checkbox"]')
      const picked = []
      boxes.forEach((box) => {
        if (box.checked && box.value) picked.push(box.value)
      })
      return picked.length > 0 ? picked : defaultCapabilitiesFor(category, adapter)
    }

    function openEditor(index) {
      if (!draft || !serverState) {
        bridge?.toast?.('状态尚未加载，请先点击「刷新状态」重试', 'warning')
        return
      }
      if (index >= 0 && index >= draft.models.length) {
        closeEditor()
        return
      }
      editingIndex = index
      editorAdapterManual = false
      $('editorError').textContent = ''
      const catSelect = $('edCategory')
      catSelect.replaceChildren(
        ...CAT_ORDER.map((cat) => el('option', { value: cat, textContent: catFullLabel(cat) })),
      )
      catSelect.disabled = false
      $('edModelId').disabled = false

      if (index >= 0) {
        const m = draft.models[index]
        $('editorTitle').textContent = '编辑模型：' + m.alias
        catSelect.value = m.category
        populateEditorAdapters(m.category, m.adapter)
        renderEditorCapabilities(m.category, m.capabilities)
        $('edAlias').value = m.alias
        $('edLabel').value = m.label
        $('edModelId').value = m.modelId
        $('edDescription').value = m.description || ''
        $('edParams').value = m.defaultParams ? JSON.stringify(m.defaultParams, null, 2) : ''
      } else {
        const initCat = activeCategoryFilter !== 'all' ? activeCategoryFilter : 'chat'
        $('editorTitle').textContent = '添加自定义模型'
        catSelect.value = initCat
        populateEditorAdapters(initCat)
        renderEditorCapabilities(initCat, defaultCapabilitiesFor(initCat, $('edAdapter').value))
        $('edAlias').value = ''
        $('edLabel').value = ''
        $('edModelId').value = '@cf/'
        $('edDescription').value = ''
        $('edParams').value = ''
      }
      $('modelEditor').classList.remove('hidden')
    }

    function closeEditor() {
      editingIndex = -1
      editorAdapterManual = false
      $('modelEditor').classList.add('hidden')
      $('editorError').textContent = ''
    }

    function applyEditor() {
      if (!draft) return
      const category = $('edCategory').value
      const adapter = $('edAdapter').value
      const alias = $('edAlias').value.trim()
      const label = $('edLabel').value.trim() || alias
      const modelId = $('edModelId').value.trim()
      const description = $('edDescription').value.trim()
      const paramsRaw = $('edParams').value.trim()

      if (!/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,39}$/.test(alias)) {
        $('editorError').textContent = '别名须以字母或数字开头，长度 1–40，仅含字母/数字/._:-'
        return
      }
      if (modelId.length > 160 || !/^@(?:cf|hf)\\/[a-zA-Z0-9._-]+(?:\\/[a-zA-Z0-9._-]+)+$/.test(modelId)) {
        $('editorError').textContent = '模型 ID 须以 @cf/ 或 @hf/ 开头且不超过 160 字符，如 @cf/meta/llama-3.3-70b-instruct-fp8-fast'
        return
      }
      if (modelId.toLowerCase() === '@cf/deepgram/flux') {
        $('editorError').textContent = '@cf/deepgram/flux 仅支持 WebSocket 实时流式连接，不支持同步适配器调用'
        return
      }
      if (label.length > 80) {
        $('editorError').textContent = '显示名称不能超过 80 个字符'
        return
      }
      const dupIdx = draft.models.findIndex((m, idx) => m.alias === alias && idx !== editingIndex)
      if (dupIdx >= 0) {
        $('editorError').textContent = '别名「' + alias + '」已被其他模型使用'
        return
      }

      let defaultParams
      if (paramsRaw) {
        try {
          const parsed = JSON.parse(paramsRaw)
          if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            $('editorError').textContent = '默认参数必须是 JSON 对象'
            return
          }
          if (Object.keys(parsed).length > 0) {
            defaultParams = parsed
          }
        } catch {
          $('editorError').textContent = '默认参数不是合法的 JSON'
          return
        }
      }

      const capabilities = readEditorCapabilities(category, adapter)

      if (editingIndex >= 0 && editingIndex < draft.models.length) {
        const old = draft.models[editingIndex]
        const prevAlias = old.alias
        const prevCategory = old.category
        const nextEntry = {
          alias,
          modelId,
          category,
          adapter,
          label,
          ...(description ? { description } : {}),
          capabilities,
          ...(defaultParams ? { defaultParams } : {}),
          enabled: true,
          isPreset: false,
        }
        draft.models[editingIndex] = nextEntry
        if (draft.defaults[prevCategory] === prevAlias) {
          if (prevCategory === category) draft.defaults[category] = alias
          else ensureCategoryDefaultValid(prevCategory)
        }
        ensureCategoryDefaultValid(category)
      } else {
        const limit = serverState?.limits?.maxModels || 64
        if (draft.models.length >= limit) {
          $('editorError').textContent = '已启用模型数量已达上限（' + limit + ' 个）'
          return
        }
        draft.models.push({
          alias,
          modelId,
          category,
          adapter,
          label,
          ...(description ? { description } : {}),
          capabilities,
          ...(defaultParams ? { defaultParams } : {}),
          enabled: true,
          isPreset: false,
        })
        if (!draft.defaults[category]) draft.defaults[category] = alias
      }

      closeEditor()
      recomputeDirty()
      renderCatalogArea()
      bridge.toast('已更新到草稿，别忘了点击「保存配置」', 'info')
    }

    function renderSettings() {
      if (!draft) return
      $('cfgEnabled').checked = Boolean(draft.enabled)
      $('cfgAllowArbitrary').checked = Boolean(draft.allowArbitraryModels)
      $('cfgTimeout').value = String(draft.defaultTimeoutMs)
    }

    function renderSnippets() {
      const snippets = [
        {
          title: '1. 声明依赖并获取服务（按需本地复制最小契约类型，勿 npm 依赖其他插件）',
          code: [
            "import { definePlugin } from '@qqbot/sdk'",
            '',
            '// 从 qflarebot-plugin-workers-ai/src/contract.ts 按需复制最小接口',
            'interface WorkersAIService {',
            '  readonly contractVersion: 1',
            '  chat(req: { model?: string; messages: Array<{ role: string; content?: string }> }): Promise<{ text: string }>',
            '}',
            '',
            'export default definePlugin({',
            "  name: 'my-plugin',",
            "  depends: { 'workers-ai': 'optional' },",
            '  commands: {',
            '    ask: {',
            '      async handler({ ctx, argText }) {',
            "        const wai = ctx.service<WorkersAIService>('workers-ai')",
            '        const res = await wai.chat({',
            "          messages: [{ role: 'user', content: argText || '你好' }],",
            '        })',
            '        return res.text',
            '      },',
            '    },',
            '  },',
            '})',
          ].join('\\n'),
        },
        {
          title: '2. 文生图 / 改图 / 语音合成 / 实时目录发现',
          code: [
            '// 查询管理员在「模型目录」中已启用的模型（零运行时目录拉取开销）',
            "const enabledChat = await wai.listModels('chat')",
            '',
            '// 文生图（FLUX.1 schnell / FLUX.2 / Leonardo，统一返回 base64）',
            "const img = await wai.generateImage({ prompt: 'a cute fox in watercolor' })",
            '',
            '// 改图（FLUX.2 Multipart，支持 HTTPS URL / Uint8Array / Base64）',
            "const edited = await wai.editImage({ prompt: 'turn into cyberpunk style', image: { url: 'https://example.com/photo.png' } })",
            '',
            '// 语音合成（Deepgram Aura 2）',
            "const audio = await wai.speak({ text: 'Hello from Workers AI', speaker: 'luna', encoding: 'mp3' })",
            '',
            '// 实时拉取 Cloudflare 官方模型目录（ctx.ai.models()）',
            "const catalog = await wai.discoverModels({ category: 'chat' })",
          ].join('\\n'),
        },
      ]

      const container = $('snippetsContainer')
      container.replaceChildren(
        ...snippets.map((s) =>
          el('div', { className: 'snippet-item' }, [
            el('div', { className: 'snippet-head' }, [
              el('strong', { textContent: s.title }),
              el('button', {
                type: 'button',
                className: 'qb-btn qb-btn--sm',
                textContent: '复制代码',
                onClick: async () => {
                  try {
                    await navigator.clipboard.writeText(s.code)
                    bridge.toast('代码已复制到剪贴板', 'success')
                  } catch {
                    bridge.toast('剪贴板不可用，请手动选中复制', 'warning')
                  }
                },
              }),
            ]),
            el('pre', { className: 'code-block', textContent: s.code }),
          ]),
        ),
      )
    }

    function renderAll() {
      if (!serverState || !draft) return
      renderHeader()
      renderOverviewStats()
      renderTestSelectors()
      renderCatalogArea()
      renderSettings()
    }

    function setStateActionDisabled(mutating) {
      $('saveBtn').disabled = mutating
      $('discardBtn').disabled = mutating
      $('resetBtn').disabled = mutating
      $('refreshBtn').disabled = mutating || stateLoadingCount > 0
    }

    async function recoverStateAndCatalog() {
      const ok = await loadState(false)
      if (ok && !catalogLoaded && !catalogLoading) {
        void fetchOfficialCatalog()
      }
    }

    function renderStateLoadError(reason) {
      const msg = '读取 Workers AI 状态失败：' + reason
      const alert = $('globalAlert')
      alert.className = 'notice notice--bad'
      alert.replaceChildren(
        el('span', { textContent: msg }),
        el('button', {
          type: 'button',
          className: 'qb-btn qb-btn--sm',
          textContent: '重试',
          onClick: () => void recoverStateAndCatalog(),
        }),
      )

      const catStatus = $('catalogStatus')
      catStatus.className = 'notice notice--warn'
      catStatus.replaceChildren(
        el('span', { textContent: '尚未加载插件状态（' + reason + '），请先重新加载状态后再拉取官方模型目录。' }),
        el('button', {
          type: 'button',
          className: 'qb-btn qb-btn--sm',
          textContent: '重新加载状态',
          onClick: () => void recoverStateAndCatalog(),
        }),
      )

      for (const id of ['runChatBtn', 'runImageBtn', 'runTtsBtn', 'runEmbedBtn']) {
        $(id).disabled = true
      }
    }

    async function loadState(preserveDraft = false) {
      if (stateMutating) return false
      const seq = ++stateSyncSeq
      stateLoadingCount += 1
      $('refreshBtn').disabled = true
      try {
        const res = await bridge.fetch('/api/state')
        if (seq !== stateSyncSeq) return false
        const data = await res.json().catch(() => null)
        if (seq !== stateSyncSeq) return false
        if (!res.ok || !data || !data.ok) {
          const reason = (data && data.error) || ('HTTP ' + res.status)
          bridge.toast('读取状态失败：' + reason, 'error')
          if (!serverState) renderStateLoadError(reason)
          return false
        }
        serverState = data
        savedSnapshot = JSON.stringify(data.config)
        if (!preserveDraft || !dirty) {
          draft = cloneConfig(data.config)
          closeEditor()
          setDirtyState(false)
        } else {
          if (draft && data.config && typeof data.config.version === 'number') {
            draft.version = data.config.version
          }
          recomputeDirty()
        }
        renderAll()
        return true
      } catch (err) {
        if (seq !== stateSyncSeq) return false
        const reason = err instanceof Error ? err.message : String(err)
        bridge.toast('读取状态失败：' + reason, 'error')
        if (!serverState) renderStateLoadError(reason)
        return false
      } finally {
        stateLoadingCount = Math.max(0, stateLoadingCount - 1)
        $('refreshBtn').disabled = stateMutating || stateLoadingCount > 0
      }
    }

    async function saveDraft() {
      if (!draft || !serverState || stateMutating) return
      stateMutating = true
      const seq = ++stateSyncSeq
      setStateActionDisabled(true)
      const submittedSnapshot = JSON.stringify(draft)
      try {
        const res = await bridge.fetch('/api/config', {
          method: 'PUT',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ config: draft }),
        })
        if (seq !== stateSyncSeq) return
        const data = await res.json().catch(() => null)
        if (seq !== stateSyncSeq) return
        if (!res.ok || !data || !data.ok) {
          bridge.toast('保存失败：' + ((data && data.error) || ('HTTP ' + res.status)), 'error')
          return
        }
        if (serverState) {
          serverState.config = data.config
          if (data.status) serverState.status = data.status
          if (data.modelsByCategory) serverState.modelsByCategory = data.modelsByCategory
          serverState.corrupt = false
        }
        savedSnapshot = JSON.stringify(data.config)
        if (draft && JSON.stringify(draft) === submittedSnapshot) {
          draft = cloneConfig(data.config)
          closeEditor()
          setDirtyState(false)
          renderAll()
          bridge.toast('配置已保存', 'success')
        } else {
          if (draft && data.config && typeof data.config.version === 'number') {
            draft.version = data.config.version
          }
          if (editingIndex >= 0 && (!draft || editingIndex >= draft.models.length)) {
            closeEditor()
          }
          recomputeDirty()
          if (dirty) {
            renderAll()
            bridge.toast('配置已保存（保存期间有新修改尚未保存）', 'warning')
          } else {
            draft = cloneConfig(data.config)
            closeEditor()
            setDirtyState(false)
            renderAll()
            bridge.toast('配置已保存', 'success')
          }
        }
      } catch (err) {
        if (seq !== stateSyncSeq) return
        bridge.toast('保存失败：' + (err instanceof Error ? err.message : String(err)), 'error')
      } finally {
        stateMutating = false
        setStateActionDisabled(false)
      }
    }

    async function resetToDefault() {
      if (!serverState) {
        bridge.toast('状态尚未加载，请先点击「刷新状态」重试', 'warning')
        return
      }
      if (stateMutating) return
      const confirmed = await openConfirmDialog({
        title: '清空配置并恢复默认',
        message: '确认清空所有已启用的模型、别名与全局设置，恢复为空默认状态？清空后可随时在模型目录重新启用。',
        confirmLabel: '确认清空',
      })
      if (!confirmed || !serverState || stateMutating) return
      stateMutating = true
      const seq = ++stateSyncSeq
      setStateActionDisabled(true)
      try {
        const res = await bridge.fetch('/api/config/reset', { method: 'POST' })
        if (seq !== stateSyncSeq) return
        const data = await res.json().catch(() => null)
        if (seq !== stateSyncSeq) return
        if (!res.ok || !data || !data.ok) {
          bridge.toast('清空配置失败：' + ((data && data.error) || ('HTTP ' + res.status)), 'error')
          return
        }
        if (serverState) {
          serverState.config = data.config
          if (data.status) serverState.status = data.status
          if (data.modelsByCategory) serverState.modelsByCategory = data.modelsByCategory
          serverState.corrupt = false
        }
        savedSnapshot = JSON.stringify(data.config)
        draft = cloneConfig(data.config)
        setDirtyState(false)
        closeEditor()
        renderAll()
        bridge.toast('已清空配置并恢复默认', 'success')
      } catch (err) {
        if (seq !== stateSyncSeq) return
        bridge.toast('清空配置失败：' + (err instanceof Error ? err.message : String(err)), 'error')
      } finally {
        stateMutating = false
        setStateActionDisabled(false)
      }
    }

    // ---------- 在线测试动作 ----------

    async function runChatTest() {
      const btn = $('runChatBtn')
      const status = $('chatStatus')
      const box = $('chatResult')
      btn.disabled = true
      status.textContent = '推理中…'
      try {
        const payload = {
          model: $('chatModel').value || undefined,
          system: $('chatSystem').value.trim() || undefined,
          prompt: $('chatPrompt').value.trim(),
          max_tokens: Number($('chatMaxTokens').value) || 256,
        }
        const res = await bridge.fetch('/api/test/chat', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(payload),
        })
        const data = await res.json().catch(() => null)
        if (!res.ok || !data || !data.ok) {
          status.textContent = '失败：' + ((data && data.error) || ('HTTP ' + res.status))
          return
        }
        status.textContent = data.latency_ms + ' ms'
        const metaParts = [data.alias + ' (' + data.model + ')', data.latency_ms + ' ms']
        if (data.usage?.total_tokens !== undefined) metaParts.push(data.usage.total_tokens + ' tokens')
        const children = [el('div', { className: 'result-meta', textContent: metaParts.join(' · ') })]
        if (data.reasoning) {
          children.push(el('div', { className: 'result-reason', textContent: '思考过程：\\n' + data.reasoning }))
        }
        children.push(el('p', { className: 'result-text', textContent: data.text || '（空文本响应）' }))
        box.replaceChildren(...children)
        box.classList.remove('hidden')
      } catch (err) {
        status.textContent = '失败：' + (err instanceof Error ? err.message : String(err))
      } finally {
        btn.disabled = (serverState?.modelsByCategory?.chat || []).length === 0
      }
    }

    async function runImageTest() {
      const btn = $('runImageBtn')
      const status = $('imageStatus')
      const box = $('imageResult')
      btn.disabled = true
      status.textContent = '生成中（首次冷启动可能需数秒）…'
      try {
        const stepsVal = Number($('imageSteps').value)
        const payload = {
          model: $('imageModel').value || undefined,
          prompt: $('imagePrompt').value.trim(),
          negative_prompt: $('imageNegPrompt').value.trim() || undefined,
          ...(Number.isFinite(stepsVal) && stepsVal > 0 ? { steps: stepsVal } : {}),
        }
        const res = await bridge.fetch('/api/test/image', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(payload),
        })
        const data = await res.json().catch(() => null)
        if (!res.ok || !data || !data.ok) {
          status.textContent = '失败：' + ((data && data.error) || ('HTTP ' + res.status))
          return
        }
        const rawMime = typeof data.contentType === 'string'
          ? data.contentType.split(';')[0].trim().toLowerCase()
          : ''
        if (!ALLOWED_IMAGE_MIMES.has(rawMime)) {
          status.textContent = '失败：不支持或不安全的图片格式（' + (rawMime || 'unknown') + '）'
          return
        }
        if (typeof data.base64 !== 'string' || !data.base64 || !BASE64_PATTERN.test(data.base64)) {
          status.textContent = '失败：模型返回的图片 Base64 数据无效'
          return
        }
        status.textContent = data.latency_ms + ' ms · ' + (data.byteSize / 1024).toFixed(1) + ' KB'
        const img = document.createElement('img')
        img.className = 'result-img'
        img.alt = 'Workers AI 生图结果'
        img.src = 'data:' + rawMime + ';base64,' + data.base64
        const meta = el('div', {
          className: 'result-meta',
          textContent: data.alias + ' (' + data.model + ') · ' + data.latency_ms + ' ms · ' + (data.byteSize / 1024).toFixed(1) + ' KB · ' + rawMime,
        })
        box.replaceChildren(meta, img)
        box.classList.remove('hidden')
      } catch (err) {
        status.textContent = '失败：' + (err instanceof Error ? err.message : String(err))
      } finally {
        btn.disabled = (serverState?.modelsByCategory?.image || []).length === 0
      }
    }

    async function runTtsTest() {
      const btn = $('runTtsBtn')
      const status = $('ttsStatus')
      const box = $('ttsResult')
      btn.disabled = true
      status.textContent = '合成中…'
      try {
        const alias = $('ttsModel').value || undefined
        const modelInfo = (serverState?.modelsByCategory?.tts || []).find((m) => m.alias === alias)
        const langOrSpeaker = $('ttsLang').value.trim()
        const payload = {
          model: alias,
          text: $('ttsText').value.trim(),
          ...(modelInfo?.adapter === 'tts-melotts'
            ? { lang: langOrSpeaker || undefined }
            : { speaker: langOrSpeaker || undefined }),
        }
        const res = await bridge.fetch('/api/test/tts', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(payload),
        })
        const data = await res.json().catch(() => null)
        if (!res.ok || !data || !data.ok) {
          status.textContent = '失败：' + ((data && data.error) || ('HTTP ' + res.status))
          return
        }
        const rawMime = typeof data.contentType === 'string'
          ? data.contentType.split(';')[0].trim().toLowerCase()
          : ''
        if (!ALLOWED_AUDIO_MIMES.has(rawMime)) {
          status.textContent = '失败：不支持的音频格式（' + (rawMime || 'unknown') + '）'
          return
        }
        if (typeof data.base64 !== 'string' || !data.base64 || !BASE64_PATTERN.test(data.base64)) {
          status.textContent = '失败：模型返回的音频 Base64 数据无效'
          return
        }
        status.textContent = data.latency_ms + ' ms · ' + (data.byteSize / 1024).toFixed(1) + ' KB'
        const audio = document.createElement('audio')
        audio.className = 'result-audio'
        audio.controls = true
        audio.src = 'data:' + rawMime + ';base64,' + data.base64
        const meta = el('div', {
          className: 'result-meta',
          textContent: data.alias + ' (' + data.model + ') · ' + data.latency_ms + ' ms · ' + (data.byteSize / 1024).toFixed(1) + ' KB · ' + rawMime,
        })
        box.replaceChildren(meta, audio)
        box.classList.remove('hidden')
      } catch (err) {
        status.textContent = '失败：' + (err instanceof Error ? err.message : String(err))
      } finally {
        btn.disabled = (serverState?.modelsByCategory?.tts || []).length === 0
      }
    }

    async function runEmbedTest() {
      const btn = $('runEmbedBtn')
      const status = $('embedStatus')
      const box = $('embedResult')
      btn.disabled = true
      status.textContent = '计算向量中…'
      try {
        const lines = $('embedText').value.split(/\\r?\\n/).map((s) => s.trim()).filter(Boolean)
        const payload = {
          model: $('embedModel').value || undefined,
          text: lines.length > 1 ? lines : (lines[0] || ''),
        }
        const res = await bridge.fetch('/api/test/embed', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(payload),
        })
        const data = await res.json().catch(() => null)
        if (!res.ok || !data || !data.ok) {
          status.textContent = '失败：' + ((data && data.error) || ('HTTP ' + res.status))
          return
        }
        status.textContent = data.latency_ms + ' ms · ' + data.dimensions + ' 维'
        const sampleStr = Array.isArray(data.sample)
          ? '[' + data.sample.map((n) => Number(n).toFixed(5)).join(', ') + ', ...]'
          : ''
        box.replaceChildren(
          el('div', {
            className: 'result-meta',
            textContent: data.alias + ' (' + data.model + ') · ' + data.count + ' 条向量 · ' + data.dimensions + ' 维 · ' + data.latency_ms + ' ms',
          }),
          el('pre', { className: 'code-block', textContent: sampleStr }),
        )
        box.classList.remove('hidden')
      } catch (err) {
        status.textContent = '失败：' + (err instanceof Error ? err.message : String(err))
      } finally {
        btn.disabled = (serverState?.modelsByCategory?.embedding || []).length === 0
      }
    }

    function bindEvents() {
      document.querySelectorAll('.tab-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
          switchTab(btn.dataset.tab)
        })
      })

      document.querySelectorAll('#testSubtabs .chip').forEach((btn) => {
        btn.addEventListener('click', () => {
          activeTest = btn.dataset.test
          document.querySelectorAll('#testSubtabs .chip').forEach((b) => b.classList.toggle('active', b === btn))
          ;['chat', 'image', 'tts', 'embed'].forEach((name) => {
            $('test-' + name).classList.toggle('hidden', name !== activeTest)
          })
        })
      })

      $('confirmCancelBtn').addEventListener('click', () => finishConfirmDialog(false))
      $('confirmOkBtn').addEventListener('click', () => finishConfirmDialog(true))
      $('confirmDialog').addEventListener('cancel', (ev) => {
        ev.preventDefault()
        finishConfirmDialog(false)
      })
      $('confirmDialog').addEventListener('close', () => {
        if (confirmResolver) {
          const resolve = confirmResolver
          confirmResolver = null
          resolve(false)
        }
      })
      $('confirmDialog').addEventListener('click', (ev) => {
        if (ev.target === $('confirmDialog')) finishConfirmDialog(false)
      })

      $('refreshBtn').addEventListener('click', async () => {
        const loaded = await loadState(true)
        if (loaded && !catalogLoaded && !catalogLoading) {
          void fetchOfficialCatalog()
        }
      })
      $('saveBtn').addEventListener('click', saveDraft)
      $('discardBtn').addEventListener('click', () => {
        if (!serverState || stateMutating) return
        draft = cloneConfig(serverState.config)
        closeEditor()
        setDirtyState(false)
        renderAll()
        bridge.toast('已撤销未保存修改', 'info')
      })
      $('resetBtn').addEventListener('click', resetToDefault)

      $('addCustomBtn').addEventListener('click', () => openEditor(-1))
      $('closeEditorBtn').addEventListener('click', closeEditor)
      $('applyEditorBtn').addEventListener('click', applyEditor)
      $('edCategory').addEventListener('change', () => {
        const cat = $('edCategory').value
        editorAdapterManual = false
        const inferred = inferClientAdapter(cat, $('edModelId').value)
        populateEditorAdapters(cat, inferred)
        renderEditorCapabilities(cat, defaultCapabilitiesFor(cat, $('edAdapter').value))
      })
      $('edAdapter').addEventListener('change', () => {
        editorAdapterManual = true
        const cat = $('edCategory').value
        if (cat === 'image-edit') {
          renderEditorCapabilities(cat, defaultCapabilitiesFor(cat, $('edAdapter').value))
        }
      })
      $('edModelId').addEventListener('input', () => {
        if (editingIndex >= 0 || editorAdapterManual) return
        const cat = $('edCategory').value
        const inferred = inferClientAdapter(cat, $('edModelId').value)
        if ($('edAdapter').value !== inferred) {
          populateEditorAdapters(cat, inferred)
          if (cat === 'image-edit') {
            renderEditorCapabilities(cat, defaultCapabilitiesFor(cat, inferred))
          }
        }
      })

      $('fetchCatalogBtn').addEventListener('click', fetchOfficialCatalog)
      $('scopeAllBtn').addEventListener('click', () => {
        activeScope = 'all'
        renderCatalogArea()
      })
      $('scopeEnabledBtn').addEventListener('click', () => {
        activeScope = 'enabled'
        renderCatalogArea()
      })
      $('catalogSearch').addEventListener('input', () => {
        if (!draft) return
        renderModelList()
      })
      $('catalogHideExp').addEventListener('change', () => renderCatalogArea())
      $('catalogShowDep').addEventListener('change', () => renderCatalogArea())

      $('ttsModel').addEventListener('change', syncTtsInputsForSelectedModel)

      $('cfgEnabled').addEventListener('change', () => {
        if (!draft) return
        draft.enabled = $('cfgEnabled').checked
        recomputeDirty()
      })
      $('cfgAllowArbitrary').addEventListener('change', () => {
        if (!draft) return
        draft.allowArbitraryModels = $('cfgAllowArbitrary').checked
        recomputeDirty()
      })
      $('cfgTimeout').addEventListener('input', () => {
        if (!draft) return
        const val = Number($('cfgTimeout').value)
        if (Number.isFinite(val)) {
          draft.defaultTimeoutMs = Math.round(val)
          recomputeDirty()
        }
      })

      $('runChatBtn').addEventListener('click', runChatTest)
      $('runImageBtn').addEventListener('click', runImageTest)
      $('runTtsBtn').addEventListener('click', runTtsTest)
      $('runEmbedBtn').addEventListener('click', runEmbedTest)
    }

    createBridge().then(async (b) => {
      bridge = b
      bridge.setTitle('Workers AI')
      bridge.setDirty?.(false)
      bindEvents()
      renderSnippets()
      const loaded = await loadState(false)
      if (loaded) {
        void fetchOfficialCatalog()
      }
    })
  </script>
</body>
</html>
`

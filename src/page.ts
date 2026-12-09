/**
 * Workers AI 插件管理页（单 HTML，运行在管理面板 sandbox iframe 中）。
 *
 * 严格遵循 QFlareBot 插件页面规范：
 * - 引入 /tokens.css（跟随面板主题与设计 token）与 /bridge.js（桥接鉴权与状态同步）
 * - 正常文档流，不套外层固定高度滚动容器
 * - 禁止向 innerHTML 拼任何字符串，所有动态节点全部通过 DOM API + textContent 构建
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
    display: flex; align-items: flex-start; justify-content: space-between; gap: var(--qb-space-3); flex-wrap: wrap;
    padding: var(--qb-space-3) var(--qb-space-4); border-radius: var(--qb-radius);
    background: var(--qb-surface-muted); border: 1px solid var(--qb-border);
    font-size: var(--qb-text-sm); color: var(--qb-fg-muted);
  }
  .notice--warn { background: var(--qb-warning-bg); color: var(--qb-warning); border-color: transparent; }
  .notice--bad { background: var(--qb-danger-bg); color: var(--qb-danger); border-color: transparent; }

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

  .form-grid { display: grid; gap: var(--qb-space-3); }
  .row-2 { display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: var(--qb-space-3); }
  .field { display: grid; gap: 6px; }
  .field label { font-size: var(--qb-text-xs); font-weight: 500; color: var(--qb-fg-muted); }
  .field .qb-input, .field select, .field textarea { width: 100%; }
  select.qb-input { padding-right: var(--qb-space-4); cursor: pointer; }
  textarea.qb-input { height: auto; min-height: 76px; padding: var(--qb-space-2) var(--qb-space-3); resize: vertical; line-height: 1.5; }
  textarea.mono-input { font-family: var(--qb-font-mono); font-size: var(--qb-text-xs); }

  .actions { display: flex; align-items: center; gap: var(--qb-space-2); flex-wrap: wrap; }
  .spacer { flex: 1; }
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
  }
  .model-row.is-disabled { opacity: 0.68; }
  .model-info { display: grid; gap: 4px; min-width: 240px; flex: 1; }
  .model-top { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
  .model-name { font-weight: 600; font-size: var(--qb-text-sm); }
  .model-id { font-family: var(--qb-font-mono); font-size: var(--qb-text-xs); color: var(--qb-fg-muted); word-break: break-all; }
  .model-desc { font-size: var(--qb-text-xs); color: var(--qb-fg-muted); margin: 2px 0 0; }
  .model-controls { display: flex; align-items: center; gap: var(--qb-space-2); flex-wrap: wrap; }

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
</style>
</head>
<body class="qb-page">
  <div class="wrap">
    <div class="header">
      <div class="title-group">
        <h1>Workers AI</h1>
        <p>Cloudflare Workers AI 统一集成底座：管理对话、生图、改图、语音与向量模型，对外导出 workers-ai 服务。</p>
      </div>
      <div class="badges" id="headerBadges"></div>
    </div>

    <div id="globalAlert" class="notice hidden"></div>

    <div class="tabs" role="tablist" aria-label="Workers AI 页面切换">
      <button type="button" class="tab-btn active" data-tab="overview">概览与测试</button>
      <button type="button" class="tab-btn" data-tab="models">模型管理</button>
      <button type="button" class="tab-btn" data-tab="settings">设置与接入</button>
    </div>

    <div id="saveBar" class="save-bar hidden">
      <span class="pill pill--warn"><span class="dot"></span>有未保存的更改</span>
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
            <p class="card-sub">按类别查看当前启用模型数量与默认别名。</p>
          </div>
          <button type="button" id="refreshBtn" class="qb-btn qb-btn--sm">刷新状态</button>
        </div>
        <div class="notice" style="margin-bottom: var(--qb-space-3)">
          <span>免费额度说明：Cloudflare Workers AI 免费套餐提供每日 <strong>10,000 Neurons</strong>，全机器人各插件共用。建议高并发场景优先选用轻量模型（如 Llama 3.1 8B / SDXL Lightning）。</span>
          <a class="ext-link" href="https://developers.cloudflare.com/workers-ai/platform/pricing/" target="_blank" rel="noopener">查看定价文档</a>
        </div>
        <div class="stat-grid" id="statGrid"></div>
      </div>

      <div class="qb-card">
        <div class="card-head">
          <div>
            <h2 class="card-title">在线测试台</h2>
            <p class="card-sub">直接通过当前 Worker 的 ctx.ai 绑定测试已保存的模型配置。</p>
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
            <button type="button" id="runChatBtn" class="qb-btn qb-btn--primary">发送测试</button>
            <span class="qb-muted" style="font-size: var(--qb-text-xs)" id="chatStatus"></span>
          </div>
          <div id="chatResult" class="result-box hidden"></div>
        </div>

        <!-- Image test -->
        <div id="test-image" class="form-grid hidden">
          <div class="row-2">
            <div class="field">
              <label for="imageModel">生图模型</label>
              <select id="imageModel" class="qb-input"></select>
            </div>
            <div class="field">
              <label for="imageSteps">采样步数（可选）</label>
              <input id="imageSteps" class="qb-input" type="number" min="1" max="50" placeholder="使用模型默认值" />
            </div>
          </div>
          <div class="field">
            <label for="imagePrompt">画面提示词（建议英文效果更佳）</label>
            <textarea id="imagePrompt" class="qb-input">A cozy cyberpunk tea shop on a rainy evening, neon reflections, warm lighting, high detail</textarea>
          </div>
          <div class="field">
            <label for="imageNegPrompt">负面提示词（SDXL 类模型支持，可选）</label>
            <input id="imageNegPrompt" class="qb-input" type="text" placeholder="例如：blurry, low quality, watermark" />
          </div>
          <div class="actions">
            <button type="button" id="runImageBtn" class="qb-btn qb-btn--primary">生成图片</button>
            <span class="qb-muted" style="font-size: var(--qb-text-xs)" id="imageStatus"></span>
          </div>
          <div id="imageResult" class="result-box hidden"></div>
        </div>

        <!-- TTS test -->
        <div id="test-tts" class="form-grid hidden">
          <div class="row-2">
            <div class="field">
              <label for="ttsModel">语音合成模型</label>
              <select id="ttsModel" class="qb-input"></select>
            </div>
            <div class="field">
              <label for="ttsLang">语言 / 音色（MeloTTS 填 zh/en，Aura 填 luna 等）</label>
              <input id="ttsLang" class="qb-input" type="text" value="zh" placeholder="zh / en / luna" />
            </div>
          </div>
          <div class="field">
            <label for="ttsText">合成文本</label>
            <textarea id="ttsText" class="qb-input">你好，欢迎使用 QFlareBot 的 Workers AI 语音合成能力。</textarea>
          </div>
          <div class="actions">
            <button type="button" id="runTtsBtn" class="qb-btn qb-btn--primary">合成试听</button>
            <span class="qb-muted" style="font-size: var(--qb-text-xs)" id="ttsStatus"></span>
          </div>
          <div id="ttsResult" class="result-box hidden"></div>
        </div>

        <!-- Embed test -->
        <div id="test-embed" class="form-grid hidden">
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
            <button type="button" id="runEmbedBtn" class="qb-btn qb-btn--primary">生成向量</button>
            <span class="qb-muted" style="font-size: var(--qb-text-xs)" id="embedStatus"></span>
          </div>
          <div id="embedResult" class="result-box hidden"></div>
        </div>
      </div>
    </section>

    <!-- Tab 2: 模型管理 -->
    <section id="tab-models" class="section hidden">
      <div class="qb-card">
        <div class="card-head">
          <div>
            <h2 class="card-title">模型目录与别名管理</h2>
            <p class="card-sub">开关内置预设模型、指定各类别默认别名，或添加自定义 @cf/... / @hf/... 模型。</p>
          </div>
          <div class="actions">
            <button type="button" id="addCustomBtn" class="qb-btn qb-btn--primary qb-btn--sm">+ 添加自定义模型</button>
            <button type="button" id="resetBtn" class="qb-btn qb-btn--danger qb-btn--sm">恢复默认</button>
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
              <input id="edLabel" class="qb-input" type="text" placeholder="例如：Llama 3.2 3B" />
            </div>
          </div>
          <div class="field">
            <label for="edModelId">Workers AI 模型 ID（@cf/... 或 @hf/...）</label>
            <input id="edModelId" class="qb-input qb-mono" type="text" placeholder="@cf/meta/llama-3.2-3b-instruct" />
          </div>
          <div class="field">
            <label for="edDescription">说明（可选）</label>
            <input id="edDescription" class="qb-input" type="text" placeholder="简短描述用途或特点" />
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

        <div class="subtabs" id="catFilterBar"></div>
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
              <div class="switch-row__desc">关闭后所有对外服务调用将返回 disabled 错误，不影响配置保存。</div>
            </div>
            <input type="checkbox" id="cfgEnabled" class="toggle" />
          </div>

          <div class="switch-row">
            <div>
              <div class="switch-row__title">允许透传未登记的模型 ID</div>
              <div class="switch-row__desc">开启后调用方可直接传入任意合法的 @cf/... 或 @hf/... 模型名；关闭后仅允许调用列表中已启用的别名。</div>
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

  <script type="module">
    import { createBridge } from '/bridge.js'

    const $ = (id) => document.getElementById(id)
    const CAT_ORDER = ['chat', 'image', 'image-edit', 'stt', 'tts', 'embedding']

    let bridge
    let serverState = null
    let savedSnapshot = ''
    let draft = null
    let dirty = false
    let activeTab = 'overview'
    let activeTest = 'chat'
    let activeCategoryFilter = 'all'
    let editingIndex = -1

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

    function renderHeader() {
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
        alert.textContent = '当前 Worker 未检测到 Workers AI 绑定（ctx.ai 为空）。请确认机器人已升级至支持 SDK v7 的 QFlareBot 版本并在部署配置中启用 AI 绑定。'
      } else if (serverState.corrupt) {
        alert.className = 'notice notice--warn'
        alert.textContent = 'KV 中存储的配置存在格式损坏，当前已回退内置默认配置。重新保存配置即可修复。'
      } else {
        alert.className = 'notice hidden'
        alert.textContent = ''
      }
    }

    function renderOverviewStats() {
      const grid = $('statGrid')
      const status = serverState.status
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

    function populateModelSelect(selectId, category) {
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
    }

    function renderTestSelectors() {
      populateModelSelect('chatModel', 'chat')
      populateModelSelect('imageModel', 'image')
      populateModelSelect('ttsModel', 'tts')
      populateModelSelect('embedModel', 'embedding')
    }

    function renderCategoryFilters() {
      const bar = $('catFilterBar')
      const counts = { all: draft.models.length }
      for (const cat of CAT_ORDER) {
        counts[cat] = draft.models.filter((m) => m.category === cat).length
      }
      const items = [
        el('button', {
          type: 'button',
          className: 'chip' + (activeCategoryFilter === 'all' ? ' active' : ''),
          textContent: '全部 (' + counts.all + ')',
          onClick: () => { activeCategoryFilter = 'all'; renderCategoryFilters(); renderModelList() },
        }),
        ...CAT_ORDER.map((cat) =>
          el('button', {
            type: 'button',
            className: 'chip' + (activeCategoryFilter === cat ? ' active' : ''),
            textContent: catLabel(cat) + ' (' + counts[cat] + ')',
            onClick: () => { activeCategoryFilter = cat; renderCategoryFilters(); renderModelList() },
          }),
        ),
      ]
      bar.replaceChildren(...items)
    }

    function ensureCategoryDefaultValid(cat) {
      const currentDef = draft.defaults[cat]
      const stillValid = currentDef && draft.models.some((m) => m.category === cat && m.alias === currentDef && m.enabled)
      if (stillValid) return
      const fallback = draft.models.find((m) => m.category === cat && m.enabled)
      draft.defaults[cat] = fallback ? fallback.alias : ''
    }

    function renderModelList() {
      const container = $('modelList')
      const rows = []
      draft.models.forEach((m, idx) => {
        if (activeCategoryFilter !== 'all' && m.category !== activeCategoryFilter) return
        const isDef = draft.defaults[m.category] === m.alias && m.enabled

        const toggle = el('input', {
          type: 'checkbox',
          className: 'toggle',
          title: m.enabled ? '点击禁用' : '点击启用',
        })
        toggle.checked = Boolean(m.enabled)
        toggle.addEventListener('change', () => {
          m.enabled = toggle.checked
          ensureCategoryDefaultValid(m.category)
          recomputeDirty()
          renderModelList()
        })

        const controls = [toggle]
        if (m.enabled && !isDef) {
          controls.push(
            el('button', {
              type: 'button',
              className: 'qb-btn qb-btn--sm',
              textContent: '设为默认',
              onClick: () => {
                draft.defaults[m.category] = m.alias
                recomputeDirty()
                renderModelList()
              },
            }),
          )
        }
        controls.push(
          el('button', {
            type: 'button',
            className: 'qb-btn qb-btn--sm',
            textContent: '编辑',
            onClick: () => openEditor(idx),
          }),
        )
        if (!m.isPreset) {
          controls.push(
            el('button', {
              type: 'button',
              className: 'qb-btn qb-btn--danger qb-btn--sm',
              textContent: '删除',
              onClick: () => {
                draft.models.splice(idx, 1)
                ensureCategoryDefaultValid(m.category)
                recomputeDirty()
                renderCategoryFilters()
                renderModelList()
              },
            }),
          )
        }

        const badges = [
          el('span', { className: 'model-name', textContent: m.label }),
          el('span', { className: 'pill', textContent: catLabel(m.category) }),
          el('span', { className: 'pill', textContent: '别名: ' + m.alias }),
        ]
        if (isDef) badges.push(el('span', { className: 'pill pill--accent', textContent: '默认' }))
        if (!m.isPreset) badges.push(el('span', { className: 'pill pill--ok', textContent: '自定义' }))

        const infoChildren = [
          el('div', { className: 'model-top' }, badges),
          el('div', { className: 'model-id', textContent: m.modelId + ' · 适配器: ' + m.adapter }),
        ]
        if (m.description) {
          infoChildren.push(el('div', { className: 'model-desc', textContent: m.description }))
        }

        rows.push(
          el('div', { className: 'model-row' + (m.enabled ? '' : ' is-disabled') }, [
            el('div', { className: 'model-info' }, infoChildren),
            el('div', { className: 'model-controls' }, controls),
          ]),
        )
      })

      if (rows.length === 0) {
        rows.push(el('div', { className: 'notice', textContent: '当前筛选下暂无模型条目，可点击右上角添加自定义模型。' }))
      }
      container.replaceChildren(...rows)
    }

    function populateEditorAdapters(category, selectedAdapter) {
      const adapters = serverState?.categories?.[category]?.adapters || ['chat']
      const opts = adapters.map((ad) =>
        el('option', { value: ad, textContent: ad + ' — ' + (serverState?.adapters?.[ad] || ad) }),
      )
      $('edAdapter').replaceChildren(...opts)
      $('edAdapter').value = adapters.includes(selectedAdapter) ? selectedAdapter : adapters[0]
    }

    function openEditor(index) {
      editingIndex = index
      $('editorError').textContent = ''
      const catSelect = $('edCategory')
      catSelect.replaceChildren(
        ...CAT_ORDER.map((cat) => el('option', { value: cat, textContent: catFullLabel(cat) })),
      )

      if (index >= 0) {
        const m = draft.models[index]
        $('editorTitle').textContent = '编辑模型：' + m.alias
        catSelect.value = m.category
        catSelect.disabled = Boolean(m.isPreset)
        populateEditorAdapters(m.category, m.adapter)
        $('edAlias').value = m.alias
        $('edLabel').value = m.label
        $('edModelId').value = m.modelId
        $('edModelId').disabled = Boolean(m.isPreset)
        $('edDescription').value = m.description || ''
        $('edParams').value = m.defaultParams ? JSON.stringify(m.defaultParams, null, 2) : ''
      } else {
        const initCat = activeCategoryFilter !== 'all' ? activeCategoryFilter : 'chat'
        $('editorTitle').textContent = '添加自定义模型'
        catSelect.value = initCat
        catSelect.disabled = false
        populateEditorAdapters(initCat)
        $('edAlias').value = ''
        $('edLabel').value = ''
        $('edModelId').value = '@cf/'
        $('edModelId').disabled = false
        $('edDescription').value = ''
        $('edParams').value = ''
      }
      $('modelEditor').classList.remove('hidden')
    }

    function closeEditor() {
      editingIndex = -1
      $('modelEditor').classList.add('hidden')
      $('editorError').textContent = ''
    }

    function applyEditor() {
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
      if (!/^@(?:cf|hf)\\/[a-zA-Z0-9._-]+(?:\\/[a-zA-Z0-9._-]+)+$/.test(modelId)) {
        $('editorError').textContent = '模型 ID 须以 @cf/ 或 @hf/ 开头，如 @cf/meta/llama-3.2-3b-instruct'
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
          defaultParams = parsed
        } catch {
          $('editorError').textContent = '默认参数不是合法的 JSON'
          return
        }
      }

      if (editingIndex >= 0) {
        const old = draft.models[editingIndex]
        const prevAlias = old.alias
        const prevCategory = old.category
        draft.models[editingIndex] = {
          ...old,
          category,
          adapter,
          alias,
          label,
          modelId,
          ...(description ? { description } : { description: undefined }),
          ...(defaultParams ? { defaultParams } : { defaultParams: undefined }),
        }
        if (draft.defaults[prevCategory] === prevAlias) {
          if (prevCategory === category) draft.defaults[category] = alias
          else ensureCategoryDefaultValid(prevCategory)
        }
        ensureCategoryDefaultValid(category)
      } else {
        draft.models.push({
          alias,
          modelId,
          category,
          adapter,
          label,
          ...(description ? { description } : {}),
          capabilities: [category === 'chat' ? 'text' : category],
          ...(defaultParams ? { defaultParams } : {}),
          enabled: true,
          isPreset: false,
        })
        if (!draft.defaults[category]) draft.defaults[category] = alias
      }

      closeEditor()
      recomputeDirty()
      renderCategoryFilters()
      renderModelList()
      bridge.toast('已更新到草稿，别忘了点击「保存配置」', 'info')
    }

    function renderSettings() {
      $('cfgEnabled').checked = Boolean(draft.enabled)
      $('cfgAllowArbitrary').checked = Boolean(draft.allowArbitraryModels)
      $('cfgTimeout').value = String(draft.defaultTimeoutMs)
    }

    function renderSnippets() {
      const snippets = [
        {
          title: '1. 声明依赖并获取服务',
          code: [
            "import { definePlugin } from '@qqbot/sdk'",
            "import type { WorkersAIService } from 'qflarebot-plugin-workers-ai'",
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
          title: '2. 文生图 / 语音合成 / 文本向量',
          code: [
            '// 文生图（自动适配 Flux JSON 与 SDXL 二进制流，返回统一 base64）',
            "const img = await wai.generateImage({ prompt: 'a cute fox in watercolor' })",
            '',
            '// 语音合成（MeloTTS / Deepgram Aura）',
            "const audio = await wai.speak({ text: '你好世界', lang: 'zh' })",
            '',
            '// 文本向量（BGE-M3）',
            "const emb = await wai.embed({ text: ['文本 A', '文本 B'] })",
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
      renderHeader()
      renderOverviewStats()
      renderTestSelectors()
      renderCategoryFilters()
      renderModelList()
      renderSettings()
    }

    async function loadState(preserveDraft = false) {
      try {
        const res = await bridge.fetch('/api/state')
        const data = await res.json().catch(() => null)
        if (!res.ok || !data || !data.ok) {
          bridge.toast('读取状态失败：' + ((data && data.error) || ('HTTP ' + res.status)), 'error')
          return
        }
        serverState = data
        savedSnapshot = JSON.stringify(data.config)
        if (!preserveDraft || !dirty) {
          draft = cloneConfig(data.config)
          setDirtyState(false)
        }
        renderAll()
      } catch (err) {
        bridge.toast('读取状态失败：' + (err instanceof Error ? err.message : String(err)), 'error')
      }
    }

    async function saveDraft() {
      const btn = $('saveBtn')
      btn.disabled = true
      try {
        const res = await bridge.fetch('/api/config', {
          method: 'PUT',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ config: draft }),
        })
        const data = await res.json().catch(() => null)
        if (!res.ok || !data || !data.ok) {
          bridge.toast('保存失败：' + ((data && data.error) || ('HTTP ' + res.status)), 'error')
          return
        }
        serverState.config = data.config
        serverState.status = data.status
        serverState.modelsByCategory = data.modelsByCategory
        serverState.corrupt = false
        savedSnapshot = JSON.stringify(data.config)
        draft = cloneConfig(data.config)
        setDirtyState(false)
        renderAll()
        bridge.toast('配置已保存', 'success')
      } catch (err) {
        bridge.toast('保存失败：' + (err instanceof Error ? err.message : String(err)), 'error')
      } finally {
        btn.disabled = false
      }
    }

    async function resetToDefault() {
      if (!confirm('确认恢复为内置默认配置？所有自定义模型与设置将被清空。')) return
      const btn = $('resetBtn')
      btn.disabled = true
      try {
        const res = await bridge.fetch('/api/config/reset', { method: 'POST' })
        const data = await res.json().catch(() => null)
        if (!res.ok || !data || !data.ok) {
          bridge.toast('恢复默认失败：' + ((data && data.error) || ('HTTP ' + res.status)), 'error')
          return
        }
        serverState.config = data.config
        serverState.status = data.status
        serverState.modelsByCategory = data.modelsByCategory
        serverState.corrupt = false
        savedSnapshot = JSON.stringify(data.config)
        draft = cloneConfig(data.config)
        setDirtyState(false)
        closeEditor()
        renderAll()
        bridge.toast('已恢复默认配置', 'success')
      } catch (err) {
        bridge.toast('恢复默认失败：' + (err instanceof Error ? err.message : String(err)), 'error')
      } finally {
        btn.disabled = false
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
        btn.disabled = false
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
        status.textContent = data.latency_ms + ' ms · ' + (data.byteSize / 1024).toFixed(1) + ' KB'
        const mime = typeof data.contentType === 'string' && data.contentType.startsWith('image/')
          ? data.contentType
          : 'image/png'
        const img = document.createElement('img')
        img.className = 'result-img'
        img.alt = 'Workers AI 生图结果'
        img.src = 'data:' + mime + ';base64,' + data.base64
        const meta = el('div', {
          className: 'result-meta',
          textContent: data.alias + ' (' + data.model + ') · ' + data.latency_ms + ' ms · ' + (data.byteSize / 1024).toFixed(1) + ' KB · ' + mime,
        })
        box.replaceChildren(meta, img)
        box.classList.remove('hidden')
      } catch (err) {
        status.textContent = '失败：' + (err instanceof Error ? err.message : String(err))
      } finally {
        btn.disabled = false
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
          ...(modelInfo?.adapter === 'tts-aura'
            ? { speaker: langOrSpeaker || undefined }
            : { lang: langOrSpeaker || undefined }),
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
        status.textContent = data.latency_ms + ' ms · ' + (data.byteSize / 1024).toFixed(1) + ' KB'
        const mime = typeof data.contentType === 'string' && data.contentType.startsWith('audio/')
          ? data.contentType
          : 'audio/mpeg'
        const audio = document.createElement('audio')
        audio.className = 'result-audio'
        audio.controls = true
        audio.src = 'data:' + mime + ';base64,' + data.base64
        const meta = el('div', {
          className: 'result-meta',
          textContent: data.alias + ' (' + data.model + ') · ' + data.latency_ms + ' ms · ' + (data.byteSize / 1024).toFixed(1) + ' KB · ' + mime,
        })
        box.replaceChildren(meta, audio)
        box.classList.remove('hidden')
      } catch (err) {
        status.textContent = '失败：' + (err instanceof Error ? err.message : String(err))
      } finally {
        btn.disabled = false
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
        btn.disabled = false
      }
    }

    function bindEvents() {
      document.querySelectorAll('.tab-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
          activeTab = btn.dataset.tab
          document.querySelectorAll('.tab-btn').forEach((b) => b.classList.toggle('active', b === btn))
          ;['overview', 'models', 'settings'].forEach((name) => {
            $('tab-' + name).classList.toggle('hidden', name !== activeTab)
          })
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

      $('refreshBtn').addEventListener('click', () => loadState(true))
      $('saveBtn').addEventListener('click', saveDraft)
      $('discardBtn').addEventListener('click', () => {
        if (!serverState) return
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
      $('edCategory').addEventListener('change', () => populateEditorAdapters($('edCategory').value))

      $('cfgEnabled').addEventListener('change', () => {
        draft.enabled = $('cfgEnabled').checked
        recomputeDirty()
      })
      $('cfgAllowArbitrary').addEventListener('change', () => {
        draft.allowArbitraryModels = $('cfgAllowArbitrary').checked
        recomputeDirty()
      })
      $('cfgTimeout').addEventListener('input', () => {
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
      await loadState(false)
    })
  </script>
</body>
</html>
`

# 博物馆多智能体协作系统（Museum MAS）部署与使用指南

本项目基于 **ACPs（Agent Collaboration Protocols）** 多智能体协作协议，面向博物馆业务场景构建了 **「展览策划（8 步顺序编排）」** 与 **「热点推文创作（热点洞察 + 双智能体并行）」** 两大智能体协作应用，并配套了零依赖、宋代青绿山水美学风格的 Web 可视化协作控制台。

---

## 1. 系统架构与端口规划

系统采用「**前端交互与桥接层（`leader-web`） → 中央调度层（`leader-api`） → 专业业务智能体层（4 个 mTLS Partner）**」三层架构：

```text
浏览器 (http://127.0.0.1:9030)
   │
   ▼
leader-web (demo-leader/web_app/webserver.py + museum_bridge.py)
   ├── 托管宋代国风静态前端 (index.html / styles.css / app.js / assets/)
   ├── /bridge/museum/*  ── 桥接 run_museum_demo.py 8步编排、全案大模型整合与热点洞察前置报告
   │
   ▼ HTTP (Direct RPC)
leader-api (http://127.0.0.1:9031 · demo-leader/leader/main.py)
   ├── museum_curation  (展览策划场景)
   └── museum_hot_post  (推文创作场景)
   │
   ▼ HTTPS + mTLS 双向证书认证
demo-partner (1 个总控父进程 + 4 个独立 Uvicorn 子进程)
   ├── museum_operation   → https://localhost:9026  (运营与观众宣传智能体)
   ├── museum_collection  → https://localhost:9027  (博物馆藏品管理智能体)
   ├── museum_creative    → https://localhost:9028  (博物馆文创开发智能体)
   └── museum_exhibition  → https://localhost:9029  (展陈设计智能体)
```

### 服务端口一览

| 组件 | 协议与默认地址 | 职责说明 |
| :--- | :--- | :--- |
| **前端与桥接服务 (`leader-web`)** | `http://127.0.0.1:9030` | 静态前端页面与 `/bridge/museum/*` 桥接接口 |
| **Leader API (`leader-api`)** | `http://127.0.0.1:9031` | ACPs 调度中心，提供 `/api/v1/submit`、`/result`、`/cancel`（文档见 `/docs`） |
| **运营与观众宣传 Agent** | `https://localhost:9026` | 观众画像分析、客流安保运营预案、宣传材料与总预算汇总 |
| **藏品管理 Agent** | `https://localhost:9027` | 馆藏文物检索初选、展品尺寸/材质/保护档案编目 |
| **文创开发 Agent** | `https://localhost:9028` | 文创概念方向提炼、正式产品规格/单价/成本设计、在售文创匹配 |
| **展陈设计 Agent** | `https://localhost:9029` | 展厅空间布局、观展动线、互动区规划与施工成本估算 |

---

## 2. 核心功能说明

### 2.1 展览策划（`museum_curation` · 8 步接力 + 全案整合）
通过 `web_app/museum_bridge.py` 直接复用根目录 `run_museum_demo.py` 的核心编排逻辑：
1. **目标观众前置校验**：若输入未包含受众群体，自动柔和追问补充；
2. **8 步顺序多智能体协作**：观众画像 → 文物初选 → 文创方向 → 产品设计 → 藏品档案 → 展陈布局 → 客流运营 → 宣传与总预算（每步经 Leader 自动压缩中转前序成果，避免 Partner 越权拒单）；
3. **全案长卷整合**：8 步结束后自动调用大模型整合生成完整《主题展览策划与实施方案》，同步追加记录至 `museum_demo_run.log`。

### 2.2 推文创作（`museum_hot_post` · 热点洞察 + 双路并行）
1. **第 1 步（隐式前置洞察）**：前端先调用 `POST /bridge/museum/hot-topic`，由运营助手调用大模型产出面向馆方编辑阅读的《观众热点与选题洞察报告》与检索关键词；
2. **第 2～3 步（双智能体并行）**：将热点结论传给 `leader-api`，同步点亮「藏品管理」与「文创开发」双路流光并行检索文物与关联在售文创；
3. **第 4 步（成稿输出）**：汇总生成可直接复制到微信公众号编辑器的完整中文推文草稿。

---

## 3. 环境准备

- **操作系统**：macOS / Linux（以下示例基于 macOS / Linux Bash 或 Zsh）
- **Python**：`>= 3.14, < 3.15`（`demo-leader` 与 `demo-partner` 均要求 Python 3.14）
- **OpenSSL**：`>= 3.0`（用于生成本地 mTLS 双向认证证书）
- **包管理工具**：推荐 [`uv`](https://docs.astral.sh/uv/) 或 [`pixi`](https://pixi.sh/)（二选一即可）
- **大模型 API**：任意兼容 OpenAI Chat Completions 协议的 API Key、Base URL 与模型名

---

## 4. 完整部署步骤（通用方式，推荐使用 `uv`）

### 第一步：拉取代码并切换到开发分支

```bash
git clone -b ziyi-dev https://github.com/rmlindajiang/ACPs-community.git
cd ACPs-community
```

### 第二步：安装 `demo-leader` 与 `demo-partner` 依赖

两个子项目均声明了本地可编辑依赖 `acps-sdk` 与 `acps-cli`，在各自目录执行 `uv sync` 即可创建独立虚拟环境并装齐依赖：

```bash
# 1. 安装 Leader 及其 Web 服务依赖
cd demo-leader
uv sync

# 2. 安装 Partner 智能体依赖
cd ../demo-partner
uv sync

# 返回仓库根目录
cd ..
```

> 若使用 `pixi` 且仓库根目录已配置 `pixi.toml`，可直接执行 `pixi install` 一次性安装共享环境（`.pixi/envs/default/bin/python`）。

### 第三步：配置环境变量（`.env`）与本地免登录开关

#### 1. 配置 `demo-leader/.env`
从示例模板复制并填写大模型凭据：

```bash
cp demo-leader/.env.example demo-leader/.env
```

编辑 `demo-leader/.env`，填入你的 LLM 配置；若本地**不启动 Keycloak OIDC 鉴权服务**，建议在末尾追加 `LEADER_OIDC_ENABLED=false`：

```dotenv
APP_ENV=development

# 必填：默认模型（Leader 规划、最终全案整合及热点洞察报告均复用此配置）
LEADER_LLM_DEFAULT_API_KEY=your_api_key
LEADER_LLM_DEFAULT_BASE_URL=https://your-openai-compatible-endpoint/v1
LEADER_LLM_DEFAULT_MODEL=your_model_name

# 可按需配置 fast / pro，或与 default 保持一致
LEADER_LLM_FAST_API_KEY=your_api_key
LEADER_LLM_FAST_BASE_URL=https://your-openai-compatible-endpoint/v1
LEADER_LLM_FAST_MODEL=your_fast_model_name

LEADER_LLM_PRO_API_KEY=your_api_key
LEADER_LLM_PRO_BASE_URL=https://your-openai-compatible-endpoint/v1
LEADER_LLM_PRO_MODEL=your_pro_model_name

# 本地无 Keycloak 时关闭 OIDC 鉴权
LEADER_OIDC_ENABLED=false
```

#### 2. 配置前端 `demo-leader/web_app/runtime-config.js`
本地关闭 OIDC 时，请将 `demo-leader/web_app/runtime-config.js` 中的 `oidc.enabled` 改为 `false`（该文件为本地运行时覆盖，注意不要将敏感环境配置误提交）：

```javascript
window.APP_CONFIG = {
  backendBase: "http://localhost:9031",
  oidc: {
    enabled: false,
    // ...其余字段保持不变
  },
};
```

#### 3. 配置 `demo-partner/.env`
从示例模板复制并填写 4 个博物馆智能体使用的 LLM 凭据：

```bash
cp demo-partner/.env.example demo-partner/.env
```

编辑 `demo-partner/.env`，填入 `PARTNER_LLM_DEFAULT_*`、`PARTNER_LLM_FAST_*` 与 `PARTNER_LLM_PRO_*`。

### 第四步：签发本地 mTLS 证书（首次部署必做）

Leader 与 4 个 Partner 之间强制使用 HTTPS mTLS 双向证书通信。仓库内置了 `acps-infra/dev-infra/dev-cert.sh`，在**仓库根目录**执行以下脚本一次性签发 Leader 与 4 个博物馆 Partner 的证书：

```bash
# 确认 OpenSSL 版本 >= 3.0
openssl version

# 1. 签发 demo-leader 客户端证书
LEADER_AIC=$(python3 -c 'import json; print(json.load(open("demo-leader/leader/atr/acs.json"))["aic"])')
bash acps-infra/dev-infra/dev-cert.sh issue-leaf \
  --ca agent \
  --common-name "${LEADER_AIC}" \
  --usage clientAuth \
  --cert-out "leader/atr/client.pem" \
  --key-out "leader/atr/client.key" \
  --bundle-out "leader/atr/trust-bundle.pem" \
  --relative-to "demo-leader"

# 2. 签发 4 个博物馆 Partner 的服务端与客户端证书
for agent_name in museum_operation museum_collection museum_creative museum_exhibition; do
  rel_dir="partners/online/${agent_name}"
  agent_aic=$(python3 -c "import json; print(json.load(open('demo-partner/${rel_dir}/acs.json'))['aic'])")

  bash acps-infra/dev-infra/dev-cert.sh issue-leaf \
    --ca agent \
    --common-name "${agent_aic}" \
    --usage serverAuth \
    --san "DNS:localhost,DNS:${agent_name},DNS:host.docker.internal,IP:127.0.0.1" \
    --cert-out "${rel_dir}/server.pem" \
    --key-out "${rel_dir}/server.key" \
    --bundle-out "${rel_dir}/trust-bundle.pem" \
    --relative-to "demo-partner"

  bash acps-infra/dev-infra/dev-cert.sh issue-leaf \
    --ca agent \
    --common-name "${agent_aic}" \
    --usage clientAuth \
    --cert-out "${rel_dir}/client.pem" \
    --key-out "${rel_dir}/client.key" \
    --relative-to "demo-partner"
done
```

> 注意：`.pem` / `.key` 证书文件属于本地运行资产，已在 `.gitignore` 中排除，切勿提交到远程仓库。

### 第五步：启动服务（3 个终端窗口，可实时看日志）

> **重要提示**：如果本机开启了 HTTP/HTTPS 代理，务必在命令前加上 `NO_PROXY="localhost,127.0.0.1,::1"`，否则 Leader 调本地 Partner 或前端桥接调本地 Leader 会走代理导致连接失败。

#### 终端 1：启动 4 个博物馆 Partner 智能体（`https://localhost:9026-9029`）
```bash
cd demo-partner
NO_PROXY="localhost,127.0.0.1,::1" no_proxy="localhost,127.0.0.1,::1" PYTHONUNBUFFERED=1 \
  uv run python -m partners.main \
  museum_operation museum_collection museum_creative museum_exhibition
```
*(说明：该命令会启动 1 个总控父进程并派生 4 个独立的 Uvicorn 子进程，按 `Ctrl+C` 可统一优雅退出。)*

#### 终端 2：启动 Leader 后端 API（`http://127.0.0.1:9031`）
```bash
cd demo-leader
NO_PROXY="localhost,127.0.0.1,::1" no_proxy="localhost,127.0.0.1,::1" PYTHONUNBUFFERED=1 \
  PYTHONPATH="$PWD/leader" \
  LEADER_RUNTIME_ROOT="$PWD" \
  LEADER_SCENARIO_ROOT="$PWD/leader/scenario" \
  uv run python -m leader.main
```

#### 终端 3：启动前端 Web 与桥接服务（`http://127.0.0.1:9030`）
```bash
cd demo-leader
NO_PROXY="localhost,127.0.0.1,::1" no_proxy="localhost,127.0.0.1,::1" PYTHONUNBUFFERED=1 \
  uv run python -m web_app.webserver \
  --host 127.0.0.1 --port 9030 --root "$PWD/web_app"
```

启动完成后，在浏览器打开 **`http://127.0.0.1:9030`** 即可使用！

---

## 5. 可选：本机 `pixi` + `scripts/local_stack.sh` 一键后台启停

如果你的本地工作区已配置 `pixi.toml` 与 `scripts/local_stack.sh`，可在仓库根目录直接一键后台托管全部 3 项服务：

```bash
# 首次自动生成 mTLS 证书并一键后台启动（4 个博物馆 Partner + Leader API + Web UI）
PYTHON_BIN="$PWD/.pixi/envs/default/bin/python" bash scripts/local_stack.sh start museum

# 查看各服务运行状态
PYTHON_BIN="$PWD/.pixi/envs/default/bin/python" bash scripts/local_stack.sh status

# 实时追踪全部后台日志
tail -f demo-leader/logs/leader.log .local-run/logs/partners.log .local-run/logs/leader-web.log

# 一键停止全部服务
PYTHON_BIN="$PWD/.pixi/envs/default/bin/python" bash scripts/local_stack.sh stop
```

---

## 6. 服务验证与快速体验

### 6.1 接口健康检查

```bash
# 1. 验证 Leader API 在线（根路径 GET / 返回 200 OK）
curl -sS http://127.0.0.1:9031/

# 2. 验证前端桥接与模型摘要能力就绪（确认 available: true 且 leaderOnline: true）
curl -sS http://127.0.0.1:9030/bridge/museum/status
```

### 6.2 推荐测试 Prompt

打开 `http://127.0.0.1:9030`，确认右上角头像绿点亮起且标题下方显示 **「智能体协作 · 后端已就绪」** 后：

- **展览策划（点击右上角「新建对话」发送）**：
  > 策划一个「明清宫廷茶事与雅集」主题特展，面向 18-35 岁年轻观众与高校大学生，总预算 40 万元以内，展厅面积约 400 平方米，展期 3 个月，希望重点突出互动体验与高颜值伴手礼文创。
- **推文创作（切换顶栏「推文创作」→「新建对话」发送）**：
  > 围绕近期年轻人热议的宋代五大名窑极简美学与“中式松弛感”热点，面向都市白领与年轻国风爱好者，推荐故宫馆藏代表瓷器及对应在售文创，写一篇适合周末打卡的微信公众号推文。

### 6.3 命令行直接运行 8 步策展 Demo（可选）

若不需要前端界面，也可以在 `partners` 和 `leader-api` 启动后直接运行根目录脚本：

```bash
cd demo-leader
NO_PROXY="localhost,127.0.0.1,::1" uv run python ../run_museum_demo.py
```

---

## 7. 前端与桥接模块结构

本次新开发的前端与桥接代码全部位于 `demo-leader/web_app/`（零构建工具、原生 HTML/CSS/JS + Python 标准库）：

```text
demo-leader/web_app/
├── index.html          # 主页面结构（顶栏双场景页签、协作画卷、阶段成果面板、历史抽屉与详情弹窗）
├── styles.css          # 宋代青绿山水与宣纸美学样式、流光珠链与呼吸金晕动效
├── app.js              # 前端核心交互、实时轮询、历史持久化与双场景编排控制
├── webserver.py        # 多线程静态文件服务器（ThreadingMixIn）+ /bridge/museum/* 路由挂载
├── museum_bridge.py    # 复用 run_museum_demo.py 的任务桥接器、大模型全案整合与热点洞察报告生成
├── config.js           # 默认配置与运行时合并逻辑
├── runtime-config.js   # 本地/部署态覆盖配置
└── assets/             # 宋代国风视觉素材
    ├── shanshui-bg.jpg     # 左侧青绿山水背景画卷
    ├── jade-hub-bg.jpg     # 中心青玉雕花主节点纹理
    └── avatar-shanshui.jpg # 顶栏宋代团扇山水头像
```

### 本地桥接接口清单（由 `webserver.py` 提供）

| 方法与路径 | 说明 |
| :--- | :--- |
| `GET /bridge/museum/status` | 检查桥接引擎、`leader-api` 连通性、LLM 整合配置及 8 步元数据 |
| `POST /bridge/museum/start` | 启动 `run_museum_demo.py` 8 步策展任务（支持目标观众前置校验与单步细化） |
| `GET /bridge/museum/jobs/{job_id}` | 轮询任务当前步骤、Partner 实况与各步阶段产出 |
| `POST /bridge/museum/jobs/{job_id}/cancel` | 中止正在运行的策展任务 |
| `POST /bridge/museum/summarize` | 手动触发大模型整合 8 步产出为完整《主题展览策划与实施方案》 |
| `POST /bridge/museum/hot-topic` | 推文创作第 1 步隐式生成《观众热点与选题洞察报告》与检索关键词 |

---

## 8. 常见问题排查（FAQ）

1. **报错 `state = failed, All connection attempts failed`**
   - 原因：4 个博物馆 Partner 智能体未启动或部分端口未就绪，或本机系统代理拦截了 `localhost` 请求。
   - 排查：确认 `https://localhost:9026-9029` 均在监听，并在启动命令中加上 `NO_PROXY="localhost,127.0.0.1,::1"`。
2. **Partner 日志出现 `RabbitMQ unavailable, group inbox disabled (Connection refused)`**
   - 正常现象，可安全忽略。本系统默认使用 **直连 RPC 模式（`direct_rpc`）**，不依赖 RabbitMQ；仅当手动切换到「群组模式（`group`）」时才需要额外部署 RabbitMQ 与 `mq-auth-server`。
3. **前端提示 `401 Unauthorized` 或跳转 OIDC 登录失败**
   - 原因：本地未启动 Keycloak，但 `leader/config.toml` 或 `web_app/runtime-config.js` 默认开启了 OIDC。
   - 解决：确认 `demo-leader/.env` 中设置了 `LEADER_OIDC_ENABLED=false`，且 `demo-leader/web_app/runtime-config.js` 中 `oidc.enabled` 为 `false`，重启 `leader-api` 并强刷浏览器（`Cmd+Shift+R`）。
4. **`/bridge/museum/status` 显示 `leaderOnline: false`**
   - 检查 `leader-api`（9031 端口）是否已启动，并确认探活地址为 `GET http://127.0.0.1:9031/`（非 `/health`）。
5. **前端修改了文件但浏览器没生效**
   - 浏览器可能缓存了旧静态资源，建议按 `Cmd+Shift+R`（Windows/Linux 为 `Ctrl+Shift+R`）强制刷新。

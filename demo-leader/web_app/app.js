/**
 * ACPs 博物馆多智能体协作策展台 · 真实系统联调主控脚本
 *
 * 完整支持：
 * 1. 自动探测真实 ACPs Leader API (GET / -> http://localhost:9031)
 * 2. 展览策划 (museum_curation)：支持 8 步真实顺序编排、单步推进、单轮追问/细化与澄清续聊
 * 3. 推文创作 (museum_hot_post)：支持双智能体并行调度（藏品管理 + 文创开发双路流光同步）与真实成果提取
 * 4. 实时解析 activeTask.partnerTasks / lastSnapshot / planning / userResult，展示真实协议实况与产出
 * 5. 后端离线或手动切换「雅集演示」时无缝兜底演示推演
 */

(function () {
    'use strict';

    // =========================================================================
    // 运行时配置（兼容既有 runtime-config.js & config.js）
    // =========================================================================
    const CONFIG = window.APP_CONFIG || {};
    const DEFAULT_BACKEND_BASE = 'http://127.0.0.1:9031';
    const API_VERSION = CONFIG.apiVersion || 'v1';
    const POLL_INTERVAL = 1500; // 1.5s 实时轮询，兼顾响应速度与服务负载
    const MAX_POLL_RETRIES = 200; // 最长约 5 分钟，匹配 Leader 300s 超时

    const runtimeBackendBase = typeof CONFIG.backendBase === 'string' ? CONFIG.backendBase.trim() : null;
    const BACKEND_BASE = runtimeBackendBase === '' ? '' : (runtimeBackendBase || DEFAULT_BACKEND_BASE);
    const BACKEND_BASE_PREFIX = BACKEND_BASE.endsWith('/') ? BACKEND_BASE.slice(0, -1) : BACKEND_BASE;

    const OIDC = Object.assign(
        {
            enabled: false,
            issuer: '',
            clientId: 'leader-web',
            scope: 'openid profile email',
            redirectUri: window.location.origin + window.location.pathname,
            postLogoutRedirectUri: window.location.origin + window.location.pathname,
        },
        CONFIG.oidc || {}
    );

    const STORAGE_KEY = 'acps_museum_history_v2';

    // =========================================================================
    // 8 步标准策展编排（与 run_museum_demo.py 完全一致） & 4 步推文视图
    // =========================================================================
    const CURATION_PIPELINE = [
        {
            step: 1,
            agent: 'operation',
            dimension: 'audience_analysis',
            skill: 'museum_operation.audience_analysis',
            partnerDisplay: '运营与观众宣传智能体',
            stepName: '观众画像',
            hubPill: '分派调研任务',
            bubble: '分析目标观众画像与参观需求',
            agentActivePill: '构建观众画像',
            agentDonePill: '画像已完成',
            taskPrompt: '分析目标观众画像、兴趣偏好、参观需求与体验期待。',
            ctaLabel: '查看观众画像',
        },
        {
            step: 2,
            agent: 'collection',
            dimension: 'artifact_collection',
            skill: 'museum_collection.search_artifacts',
            partnerDisplay: '博物馆藏品管理智能体',
            stepName: '文物初选',
            hubPill: '检索馆藏文物',
            bubble: '联网检索并筛选馆藏候选文物',
            agentActivePill: '检索馆藏文物',
            agentDonePill: '已选出 3 件',
            taskPrompt: '在故宫博物院馆藏范围内联网检索并筛选 3-5 件候选文物。',
            ctaLabel: '查看文物清单',
        },
        {
            step: 3,
            agent: 'creative',
            dimension: 'creative_development',
            skill: 'museum_creative.direction_design',
            partnerDisplay: '博物馆文创开发智能体',
            stepName: '文创方向',
            hubPill: '征集文创方向',
            bubble: '围绕候选文物提炼文创概念方向',
            agentActivePill: '构思文创方向',
            agentDonePill: '方向已拟定',
            taskPrompt: '根据候选文物与观众画像，提出 3 个可开发的文创方向。',
            ctaLabel: '查看概念方向',
        },
        {
            step: 4,
            agent: 'creative',
            dimension: 'creative_development',
            skill: 'museum_creative.product_design',
            partnerDisplay: '博物馆文创开发智能体',
            stepName: '产品设计',
            hubPill: '分派设计任务',
            bubble: '请细化莲瓣茶盏设计',
            agentActivePill: '拟定产品规格',
            agentDonePill: '规格已定稿',
            taskPrompt: '对已选定的文创方向完成正式产品设计（含数量/单价/成本估算）。',
            ctaLabel: '查看设计稿',
        },
        {
            step: 5,
            agent: 'collection',
            dimension: 'artifact_collection',
            skill: 'museum_collection.artifact_catalog',
            partnerDisplay: '博物馆藏品管理智能体',
            stepName: '藏品档案',
            hubPill: '核校藏品档案',
            bubble: '补充展品尺寸与温湿度保护要求',
            agentActivePill: '整理展品档案',
            agentDonePill: '档案已完备',
            taskPrompt: '对已选定文物补充尺寸、材质、工艺、保护要求等公开资料。',
            ctaLabel: '查看文物档案',
        },
        {
            step: 6,
            agent: 'exhibition',
            dimension: 'exhibition_design',
            skill: 'museum_exhibition.layout_design',
            partnerDisplay: '展陈设计智能体',
            stepName: '展陈布局',
            hubPill: '统筹空间展陈',
            bubble: '规划展厅布局动线与施工成本',
            agentActivePill: '规划展厅动线',
            agentDonePill: '动线已落图',
            taskPrompt: '综合展品与文创产品，完成展厅布局、动线、互动区，并估算施工成本。',
            ctaLabel: '查看展陈布局',
        },
        {
            step: 7,
            agent: 'operation',
            dimension: 'audience_analysis',
            skill: 'museum_operation.operation_planning',
            partnerDisplay: '运营与观众宣传智能体',
            stepName: '客流运营',
            hubPill: '制定运营预案',
            bubble: '测算高峰客流分流与安保人力',
            agentActivePill: '测算客流安保',
            agentDonePill: '运营预案就绪',
            taskPrompt: '完成客流、分流/排队、疏散、安保/引导/讲解/人员配置，并给出人员费用估算。',
            ctaLabel: '查看运营方案',
        },
        {
            step: 8,
            agent: 'operation',
            dimension: 'audience_analysis',
            skill: 'museum_operation.operation_planning',
            partnerDisplay: '运营与观众宣传智能体',
            stepName: '宣传总预算',
            hubPill: '汇总策展全案',
            bubble: '整合宣传方案与全案总成本预算',
            agentActivePill: '核定总预算',
            agentDonePill: '全案已成卷',
            taskPrompt: '生成宣传/讲解材料，并汇总形成最终总体成本预算。',
            ctaLabel: '查看全案报告',
        },
    ];

    const HOTPOST_PIPELINE = [
        {
            step: 1,
            agent: 'operation',
            dimension: 'audience_trends',
            skill: 'museum_operation.audience_trends',
            partnerDisplay: '运营与观众宣传智能体',
            stepName: '热点洞察',
            hubPill: '分析观众热点',
            bubble: '提取推文选题与核心关键词',
            agentActivePill: '解析热点主题',
            agentDonePill: '热点已锁定',
            taskPrompt: '结合观众近期兴趣热点，确定本次博物馆推文的选题方向与目标受众。',
            ctaLabel: '查看热点洞察',
        },
        {
            step: 2,
            agent: 'collection',
            dimension: 'artifact_collection',
            skill: 'museum_collection.search_artifacts',
            partnerDisplay: '博物馆藏品管理智能体',
            stepName: '文物遴选',
            hubPill: '调取馆藏文物',
            bubble: '并行检索契合热点的馆藏文物',
            agentActivePill: '检索文物档案',
            agentDonePill: '已选出文物',
            taskPrompt: '按热点主题检索馆藏文物，输出真实 artifact_id 与赏析看点。',
            ctaLabel: '查看文物清单',
        },
        {
            step: 3,
            agent: 'creative',
            dimension: 'creative_matching',
            skill: 'museum_creative.search_products',
            partnerDisplay: '博物馆文创开发智能体',
            stepName: '文创匹配',
            hubPill: '匹配关联文创',
            bubble: '按 artifact_id 匹配在售文创',
            agentActivePill: '核对在售文创',
            agentDonePill: '已匹配文创',
            taskPrompt: '依据文物 artifact_id 匹配真实在售文创产品、价格与卖点。',
            ctaLabel: '查看匹配文创',
        },
        {
            step: 4,
            agent: 'exhibition',
            dimension: 'editorial_draft',
            skill: 'museum_operation.draft_post',
            partnerDisplay: '运营与观众宣传智能体',
            stepName: '推文成稿',
            hubPill: '整合公众号推文',
            bubble: '按真实配对结果生成推文草稿',
            agentActivePill: '撰写推文草稿',
            agentDonePill: '推文已成稿',
            taskPrompt: '生成可直接复制到微信公众号编辑器的完整中文推文草稿与协作记录。',
            ctaLabel: '查看推文草稿',
        },
    ];

    // =========================================================================
    // 初始展示样板（首屏精准呈现设计稿状态；发起真实请求后会全量替换为真实后端产出）
    // =========================================================================
    function createSongCurationSampleSteps() {
        return {
            1: {
                title: '年轻雅集受众画像',
                subtitle: '运营宣传 · 观众分析（示例）',
                sections: [
                    { heading: '核心客群', text: '18–35 岁新中式美学与国潮文化爱好者，偏好沉浸体验、轻社交打卡与高颜值生活器物。' },
                    { heading: '参观期待', text: '节奏控制在 45–60 分钟，反感冗长说教展板，期待「点茶/焚香」互动场景与可带走的实用文创。' },
                    { heading: '传播锚点', text: '小红书高饱和青绿视觉构图、器物极简线稿与宋词意境签文。' },
                ],
                markdown: `## 一、目标观众画像（示例预置）\n\n- **核心年龄**：18–35 岁高校青年、设计师与城市白领\n- **消费特征**：愿为「器物美学 + 日常实用」的轻量限定文创买单（主力价格带 68–168 元）\n- **观展动线诉求**：单向流畅不绕路，设置 3 处高出片打卡节点与 1 处感官交互体验区`,
            },
            2: {
                title: '宋代雅器三珍',
                subtitle: '藏品管理 · 候选文物 3 件（示例）',
                sections: [
                    { heading: '汝窑天青釉莲花式温碗', text: '北宋 · 瓷器。十瓣莲花造型如微绽清莲，釉色雨过天青，器形轻灵典雅。' },
                    { heading: '龙泉窑青釉弦纹三足炉', text: '南宋 · 瓷器。仿古鬲式炉形，梅子青釉莹润如玉，体现宋代文人焚香清赏之风。' },
                    { heading: '建窑黑釉兔毫盏', text: '宋代 · 茶器。胎厚保温，釉面银蓝兔毫丝丝垂流，乃宋代斗茶点茶之绝配。' },
                ],
                markdown: `## 二、候选馆藏文物清单（示例预置）\n\n| 文物编号 | 文物名称 | 年代 | 材质工艺 |\n|---|---|---|---|\n| SONG-001 | 汝窑天青釉莲花式温碗 | 北宋 | 天青釉瓷 |\n| SONG-002 | 龙泉窑青釉弦纹三足炉 | 南宋 | 梅子青釉 |\n| SONG-003 | 建窑黑釉兔毫盏 | 宋代 | 黑釉结晶 |`,
            },
            3: {
                title: '宋韵文创三方向',
                subtitle: '文创开发 · 概念提案（示例）',
                sections: [
                    { heading: '方案一 · 莲瓣茶盏', text: '取法汝窑莲花式温碗弧线，打造日常手冲/品茗两用天青釉茶盏与同形盏托。' },
                    { heading: '方案二 · 梅青线香碟', text: '转译龙泉三足炉比例，配宋代鹅梨帐中香小支装，适配书桌治愈场景。' },
                    { heading: '方案三 · 兔毫鎏金书签', text: '以建窑兔毫釉变纹理作金属蚀刻，轻量低客单，适合年轻观众集礼分享。' },
                ],
                markdown: `## 三、文创概念方向（示例预置）\n\n1. **莲瓣茶盏（主推方案一）**：高辨识度器型 + 日用高频场景。\n2. **梅青线香碟（方案二）**：延展宋代「焚香」雅趣。\n3. **兔毫书签套组（方案三）**：轻量伴手礼引流款。`,
            },
            4: {
                title: '莲瓣茶盏',
                subtitle: '文创开发 · 方案一',
                isLotusBlueprint: true,
                sections: [
                    { heading: '设计构思', text: '提取莲花式碗的弧线，让杯口如花瓣舒展。盏托沿用相同轮廓。' },
                    { heading: '材质与工艺', text: '天青釉青瓷，口沿描金。' },
                    { heading: '试制估算', formula: '300 套 × 128 元', total: '合计 38,400 元' },
                ],
                markdown: `## 四、正式产品设计：莲瓣茶盏（方案一）\n\n- **设计构思**：提取莲花式碗的弧线，让杯口如花瓣舒展。盏托沿用相同轮廓。\n- **材质与工艺**：天青釉青瓷，口沿描金。\n- **试制估算（演示估算）**：**300 套 × 128 元 = 合计 38,400 元**。`,
            },
        };
    }

    function createHotPostSampleSteps() {
        return {
            1: {
                title: '宋瓷与点茶热潮',
                subtitle: '运营助手 · 热点洞察（示例）',
                sections: [
                    { heading: '选题切入', text: '围绕年轻观众喜爱的「宋代五大名窑」「雨过天青」「宋式点茶」热点切入。' },
                    { heading: '提示', text: '在底部输入框发送推文主题，即可实时触发 ACPs 后端并行调用藏品管理与文创开发智能体生成真实推文！' },
                ],
                markdown: `## 热点洞察（示例预置）\n\n发送任意推文主题后，运营 Leader 将并行调用真实 \`museum_collection\` 与 \`museum_creative\` 智能体，按真实 \`artifact_id\` 配对生成公众号推文。`,
            },
        };
    }

    // =========================================================================
    // 应用全局状态
    // =========================================================================
    const appState = {
        scenario: 'museum_curation', // museum_curation | museum_hot_post
        view: 'collab', // collab | plan
        engine: 'auto', // auto | live | demo
        mode: 'direct_rpc', // direct_rpc | group
        flow: 'step8', // step8 | single
        backendOnline: false,
        backendInfo: null,
        bridgeAvailable: false,
        bridgeHasSummary: false,
        activeJobId: null,

        isRunning: false,
        runPhaseText: '',
        runStartMs: 0,
        elapsedTimer: null,
        abortController: null,
        pollTimer: null,

        sessionId: 'demo_song_aesthetics',
        activeTaskId: null,
        pendingClarification: null, // { sessionId, activeTaskId, targetStep }
        pendingAudienceNeed: null, // { need, startStep, endStep, isFreshRun }

        exhibitionTitle: '宋代生活美学',
        sealChars: ['宋', '雅', '韵', '集'],
        requirement: '策划一个宋代生活美学主题展览，面向年轻观众，预算50万元以内，展厅约500平米',
        currentStep: 4,
        selectedAgent: 'creative',
        selectedStep: 4,
        isRealSession: false, // 标记当前是否为真实 ACPs 后端产出
        stepOutputs: createSongCurationSampleSteps(),
        stepRelays: {}, // { [stepNum]: rawMarkdown } 传给下一步的真实中转上下文
        finalPlan: '', // run_museum_demo._final_summary 生成的最终整合《实施方案》
        nodeOverrides: null, // 实时后端运行态覆盖 { collection: {...}, _activeAgents: [...], _bubble: '...' }

        scenarioCache: {
            museum_hot_post: {
                exhibitionTitle: '宋瓷青绿热点推文',
                sealChars: ['青', '绿', '雅', '集'],
                requirement: '围绕近期年轻人喜欢的宋代五大名窑与茶文化热点，推荐馆藏文物及文创，生成一篇微信公众号推文',
                currentStep: 1,
                selectedAgent: 'operation',
                selectedStep: 1,
                isRealSession: false,
                stepOutputs: createHotPostSampleSteps(),
                stepRelays: {},
                sessionId: 'demo_song_hot_post',
                activeTaskId: null,
                pendingClarification: null,
            },
        },

        history: [],
    };

    const authState = {
        discovery: null,
        accessToken: null,
        refreshToken: null,
        idToken: null,
        expiresAt: 0,
        profile: null,
    };

    // =========================================================================
    // DOM 引用
    // =========================================================================
    const els = {
        tabCuration: document.getElementById('tabCuration'),
        tabHotPost: document.getElementById('tabHotPost'),
        historyBtn: document.getElementById('historyBtn'),
        settingsBtn: document.getElementById('settingsBtn'),
        settingsPopover: document.getElementById('settingsPopover'),
        connectionDot: document.getElementById('connectionDot'),
        apiStatusPill: document.getElementById('apiStatusPill'),
        engineSelector: document.getElementById('engineSelector'),
        modeSelector: document.getElementById('modeSelector'),
        flowSelector: document.getElementById('flowSelector'),
        sessionIdText: document.getElementById('sessionIdText'),
        apiBaseText: document.getElementById('apiBaseText'),
        authRow: document.getElementById('authRow'),
        authDisplay: document.getElementById('authDisplay'),
        recheckApiBtn: document.getElementById('recheckApiBtn'),
        newSessionBtn: document.getElementById('newSessionBtn'),
        logoutBtn: document.getElementById('logoutBtn'),

        exhibitionTitle: document.getElementById('exhibitionTitle'),
        vermilionSeal: document.getElementById('vermilionSeal'),
        collabLiveDot: document.getElementById('collabLiveDot'),
        collabSubtitleText: document.getElementById('collabSubtitleText'),
        viewCollabBtn: document.getElementById('viewCollabBtn'),
        viewPlanBtn: document.getElementById('viewPlanBtn'),
        collabView: document.getElementById('collabView'),
        planView: document.getElementById('planView'),
        planModeBadge: document.getElementById('planModeBadge'),
        planUpdatedText: document.getElementById('planUpdatedText'),
        planMarkdownBody: document.getElementById('planMarkdownBody'),
        copyPlanBtn: document.getElementById('copyPlanBtn'),
        exportPlanBtn: document.getElementById('exportPlanBtn'),

        activeFlowLayer: document.getElementById('activeFlowLayer'),
        dispatchBubble: document.getElementById('dispatchBubble'),
        dispatchBubbleText: document.getElementById('dispatchBubbleText'),
        hubLabel: document.getElementById('hubLabel'),
        pillHub: document.getElementById('pill-hub'),

        composerForm: document.getElementById('composerForm'),
        composerInput: document.getElementById('composerInput'),
        composerSendBtn: document.getElementById('composerSendBtn'),
        sendIcon: document.getElementById('sendIcon'),
        stopIcon: document.getElementById('stopIcon'),
        quickMenuBtn: document.getElementById('quickMenuBtn'),
        quickMenu: document.getElementById('quickMenu'),
        quickAdvanceHint: document.getElementById('quickAdvanceHint'),
        quickRunAllTitle: document.getElementById('quickRunAllTitle'),
        quickRunAllDesc: document.getElementById('quickRunAllDesc'),

        stageStepLabel: document.getElementById('stageStepLabel'),
        prevStepBtn: document.getElementById('prevStepBtn'),
        nextStepBtn: document.getElementById('nextStepBtn'),
        progressTrack: document.getElementById('progressTrack'),
        progressFill: document.getElementById('progressFill'),
        progressPct: document.getElementById('progressPct'),
        stageDeliverable: document.getElementById('stageDeliverable'),
        primaryCtaBtn: document.getElementById('primaryCtaBtn'),
        expandResultBtn: document.getElementById('expandResultBtn'),
        copyResultBtn: document.getElementById('copyResultBtn'),

        historyBackdrop: document.getElementById('historyBackdrop'),
        historyDrawer: document.getElementById('historyDrawer'),
        closeHistoryBtn: document.getElementById('closeHistoryBtn'),
        historyList: document.getElementById('historyList'),

        detailModalBackdrop: document.getElementById('detailModalBackdrop'),
        detailModalBadge: document.getElementById('detailModalBadge'),
        detailModalTitle: document.getElementById('detailModalTitle'),
        detailModalBody: document.getElementById('detailModalBody'),
        modalStepDots: document.getElementById('modalStepDots'),
        modalCopyBtn: document.getElementById('modalCopyBtn'),
        closeModalBtn: document.getElementById('closeModalBtn'),
        modalNextStepBtn: document.getElementById('modalNextStepBtn'),

        toast: document.getElementById('toast'),
    };

    const SATELLITE_AGENTS = ['collection', 'operation', 'creative', 'exhibition'];

    // =========================================================================
    // 工具函数
    // =========================================================================
    function getPipeline() {
        return appState.scenario === 'museum_hot_post' ? HOTPOST_PIPELINE : CURATION_PIPELINE;
    }

    function shouldUseLiveBackend() {
        return appState.engine === 'live' || (appState.engine === 'auto' && appState.backendOnline);
    }

    function escapeHtml(str) {
        return String(str || '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;');
    }

    let toastTimer = null;
    function showToast(msg, duration = 2600) {
        if (!els.toast) return;
        els.toast.textContent = msg;
        els.toast.classList.remove('hidden');
        clearTimeout(toastTimer);
        toastTimer = setTimeout(() => {
            els.toast.classList.add('hidden');
        }, duration);
    }

    async function copyToClipboard(text, successMsg = '已复制到剪贴板') {
        try {
            await navigator.clipboard.writeText(text);
            showToast(successMsg);
        } catch {
            const ta = document.createElement('textarea');
            ta.value = text;
            ta.style.position = 'fixed';
            ta.style.opacity = '0';
            document.body.appendChild(ta);
            ta.select();
            document.execCommand('copy');
            document.body.removeChild(ta);
            showToast(successMsg);
        }
    }

    function extractTitleFromQuery(query, fallback) {
        const clean = String(query || '').trim();
        // 匹配「策划一个宋代生活美学主题展览」或「办一个面对大学生的清代宫廷文化展」
        const m1 = clean.match(/(?:策划|办|筹办|做)(?:一个|一场|个)?(?:(?:面向|面对)[^，,。；;\s的]{1,10}的)?[「“"']?([^，,。；;\s「」“”"']{2,16}?)(?:主题)?展览/);
        if (m1 && m1[1]) return m1[1];
        const m2 = clean.match(/(?:策划|办|筹办|做)(?:一个|一场|个)?(?:(?:面向|面对)[^，,。；;\s的]{1,10}的)?[「“"']?([^，,。；;\s「」“”"']{2,14}?展)/);
        if (m2 && m2[1]) return m2[1];
        const m3 = clean.match(/围绕([^，,。；;\s]{2,12}?)(?:热点|主题|文物)/);
        if (m3 && m3[1]) return `${m3[1]}专题`;
        if (clean.length >= 4 && clean.length <= 14) return clean;
        return fallback;
    }

    function deriveSealChars(title) {
        const han = String(title || '').replace(/[^\u4e00-\u9fa5]/g, '');
        if (han.length >= 4) return [han[0], han[1], han[2], han[3]];
        if (han.length === 3) return [han[0], han[1], han[2], '集'];
        if (han.length === 2) return [han[0], han[1], '雅', '集'];
        return ['宋', '雅', '韵', '集'];
    }

    function renderMarkdown(md) {
        if (!md) return '<p>暂无产出内容。</p>';
        const lines = String(md).replace(/\r\n/g, '\n').split('\n');
        let html = '';
        let inUl = false;
        let inOl = false;
        let inTable = false;

        const closeLists = () => {
            if (inUl) { html += '</ul>'; inUl = false; }
            if (inOl) { html += '</ol>'; inOl = false; }
        };
        const closeTable = () => {
            if (inTable) { html += '</tbody></table>'; inTable = false; }
        };
        const inlineFmt = (raw) => {
            return escapeHtml(raw)
                .replace(/`([^`]+)`/g, '<code>$1</code>')
                .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
                .replace(/\*([^*]+)\*/g, '<em>$1</em>');
        };

        for (let i = 0; i < lines.length; i++) {
            const line = lines[i].trim();
            if (!line) {
                closeLists();
                closeTable();
                continue;
            }
            if (/^---+$/.test(line)) {
                closeLists();
                closeTable();
                html += '<hr class="deliverable-divider" />';
                continue;
            }
            if (line.startsWith('|') && line.endsWith('|')) {
                closeLists();
                const cells = line.slice(1, -1).split('|').map((c) => c.trim());
                if (cells.every((c) => /^:?-{2,}:?$/.test(c))) continue;
                if (!inTable) {
                    inTable = true;
                    html += '<table><thead><tr>' + cells.map((c) => `<th>${inlineFmt(c)}</th>`).join('') + '</tr></thead><tbody>';
                } else {
                    html += '<tr>' + cells.map((c) => `<td>${inlineFmt(c)}</td>`).join('') + '</tr>';
                }
                continue;
            } else {
                closeTable();
            }

            // 文物/文创文字配图占位符：![文物图片占位：ART-001] 或 ![说明](url)
            const imgPhMatch = line.match(/^!\[([^\]]+)\](?:\([^)]*\))?$/);
            if (imgPhMatch) {
                closeLists();
                closeTable();
                html += `<div class="md-img-placeholder">${escapeHtml(imgPhMatch[1])}</div>`;
                continue;
            }

            if (line.startsWith('#### ')) {
                closeLists();
                html += `<h4>${inlineFmt(line.slice(5))}</h4>`;
                continue;
            }
            if (line.startsWith('### ')) {
                closeLists();
                html += `<h3>${inlineFmt(line.slice(4))}</h3>`;
                continue;
            }
            if (line.startsWith('## ')) {
                closeLists();
                html += `<h2>${inlineFmt(line.slice(3))}</h2>`;
                continue;
            }
            if (line.startsWith('# ')) {
                closeLists();
                html += `<h1>${inlineFmt(line.slice(2))}</h1>`;
                continue;
            }
            if (line.startsWith('> ')) {
                closeLists();
                html += `<blockquote>${inlineFmt(line.slice(2))}</blockquote>`;
                continue;
            }
            if (/^[-*•]\s+/.test(line)) {
                if (inOl) { html += '</ol>'; inOl = false; }
                if (!inUl) { html += '<ul>'; inUl = true; }
                html += `<li>${inlineFmt(line.replace(/^[-*•]\s+/, ''))}</li>`;
                continue;
            }
            if (/^\d+\.\s+/.test(line)) {
                if (inUl) { html += '</ul>'; inUl = false; }
                if (!inOl) { html += '<ol>'; inOl = true; }
                html += `<li>${inlineFmt(line.replace(/^\d+\.\s+/, ''))}</li>`;
                continue;
            }
            closeLists();
            html += `<p>${inlineFmt(line)}</p>`;
        }

        closeLists();
        closeTable();
        return html;
    }

    // =========================================================================
    // ACPs Leader API 通信层
    // =========================================================================
    function apiUrl(path) {
        if (location.port === '9031' || BACKEND_BASE === '') return path;
        return BACKEND_BASE_PREFIX + path;
    }

    function oidcEnabled() {
        return Boolean(OIDC.enabled && typeof OIDC.issuer === 'string' && OIDC.issuer.trim());
    }

    async function apiFetch(path, options = {}) {
        const headers = new Headers(options.headers || {});
        if (!headers.has('Content-Type') && options.body !== undefined) {
            headers.set('Content-Type', 'application/json');
        }
        if (oidcEnabled() && authState.accessToken) {
            headers.set('Authorization', `Bearer ${authState.accessToken}`);
        }
        return fetch(apiUrl(path), Object.assign({}, options, { headers }));
    }

    /**
     * 探测本地桥接（/bridge/museum/status）与 Leader API 根端点 GET /
     */
    async function probeBackend() {
        els.apiBaseText.textContent = BACKEND_BASE || window.location.origin;

        // 1. 先探测同源 webserver.py 挂载的 run_museum_demo 桥接接口
        try {
            const bCtrl = new AbortController();
            const bTimer = setTimeout(() => bCtrl.abort(), 2500);
            const bResp = await fetch('/bridge/museum/status', {
                method: 'GET',
                headers: { Accept: 'application/json' },
                signal: bCtrl.signal,
            });
            clearTimeout(bTimer);
            if (bResp.ok) {
                const bData = await bResp.json().catch(() => ({}));
                appState.bridgeAvailable = Boolean(bData.available);
                appState.bridgeHasSummary = Boolean(bData.hasLlmSummary);
                if (bData.leaderOnline) {
                    appState.backendOnline = true;
                }
            } else {
                appState.bridgeAvailable = false;
            }
        } catch {
            appState.bridgeAvailable = false;
        }

        // 2. 探测 Leader API 根端点（推文创作仍直接调 Leader API）
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 3000);
        try {
            const resp = await fetch(apiUrl('/'), {
                method: 'GET',
                headers: { Accept: 'application/json' },
                signal: controller.signal,
            });
            if (resp.ok) {
                const data = await resp.json().catch(() => ({}));
                appState.backendOnline = true;
                appState.backendInfo = data;
            } else if (!appState.bridgeAvailable) {
                appState.backendOnline = false;
            }
        } catch {
            if (!appState.bridgeAvailable) {
                appState.backendOnline = false;
            }
        } finally {
            clearTimeout(timer);
        }
        updateConnectionUi();
        renderGraph();
    }

    function updateConnectionUi() {
        const useLive = shouldUseLiveBackend();
        els.connectionDot.classList.remove('is-online', 'is-demo');
        els.apiStatusPill.classList.remove('is-online', 'is-demo');

        if (appState.backendOnline) {
            els.connectionDot.classList.add('is-online');
            els.apiStatusPill.classList.add('is-online');
            els.apiStatusPill.textContent = useLive
                ? (appState.bridgeAvailable ? '已桥接 run_museum_demo' : 'ACPs 实时在线')
                : '后端在线 · 演示中';
        } else {
            els.connectionDot.classList.add('is-demo');
            els.apiStatusPill.classList.add('is-demo');
            els.apiStatusPill.textContent = appState.engine === 'live' ? '后端未响应' : '离线演示模式';
        }
        els.sessionIdText.textContent = appState.sessionId || '—';

        if (els.quickRunAllTitle && els.quickRunAllDesc) {
            if (appState.scenario === 'museum_hot_post') {
                els.quickRunAllTitle.textContent = useLive ? '真实执行：并行生成热点推文' : '演示推演：生成热点推文';
                els.quickRunAllDesc.textContent = '并行调度藏品管理与文创开发智能体，自动配对成稿';
            } else {
                els.quickRunAllTitle.textContent = useLive
                    ? (appState.bridgeAvailable ? '真实执行：8 步编排 + 全案整合' : '真实执行：完整 8 步策展编排')
                    : '演示推演：8 步策展流程';
                els.quickRunAllDesc.textContent = appState.bridgeAvailable
                    ? '通过 run_museum_demo.py 依次调度四智能体并自动生成《实施方案》'
                    : '按 ACPs 协议顺序调用四大博物馆智能体生成完整方案';
            }
        }
    }

    async function submitToLeader(query, sessionId = null, activeTaskId = null, signal = null) {
        const payload = {
            query,
            mode: appState.mode,
            clientRequestId: `web_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        };
        if (sessionId) payload.sessionId = sessionId;
        if (activeTaskId) payload.activeTaskId = activeTaskId;

        const resp = await apiFetch(`/api/${API_VERSION}/submit`, {
            method: 'POST',
            body: JSON.stringify(payload),
            signal,
        });
        const json = await resp.json().catch(() => ({}));
        if (!resp.ok || json.error) {
            const err = json.error || json.detail || { code: resp.status, message: `HTTP ${resp.status}` };
            throw new Error(`[${err.code || resp.status}] ${err.message || '提交失败'}`);
        }
        return json.result;
    }

    async function fetchLeaderResult(sessionId, taskId = null, signal = null) {
        let path = `/api/${API_VERSION}/result/${encodeURIComponent(sessionId)}`;
        if (taskId) path += `?taskId=${encodeURIComponent(taskId)}`;
        const resp = await apiFetch(path, { method: 'GET', signal });
        const json = await resp.json().catch(() => ({}));
        if (!resp.ok || json.error) {
            const err = json.error || json.detail || { code: resp.status, message: `HTTP ${resp.status}` };
            throw new Error(`[${err.code || resp.status}] ${err.message || '查询失败'}`);
        }
        return json.result;
    }

    async function cancelLeaderTask(sessionId) {
        if (!sessionId || sessionId.startsWith('demo_')) return;
        try {
            await apiFetch(`/api/${API_VERSION}/cancel/${encodeURIComponent(sessionId)}`, {
                method: 'POST',
                body: JSON.stringify({ delete_session: false }),
            });
        } catch {
            // 忽略取消网络错误
        }
    }

    // =========================================================================
    // 提取真实 Partner Snapshot 数据（兼容 products / status.dataItems / 多种结构）
    // =========================================================================
    function extractPartnerSnapshotText(partnerTask) {
        if (!partnerTask) return '';
        const chunks = [];
        const snap = partnerTask.lastSnapshot || partnerTask.last_snapshot;
        if (snap) {
            const statusItems = snap.status?.dataItems || snap.status?.data_items || [];
            statusItems.forEach((it) => {
                if (it?.text) chunks.push(it.text);
                else if (it?.data) chunks.push(JSON.stringify(it.data, null, 2));
            });
            const products = snap.products || [];
            products.forEach((prod) => {
                if (typeof prod === 'string') {
                    chunks.push(prod);
                    return;
                }
                const items = prod?.dataItems || prod?.data_items || [];
                if (items.length > 0) {
                    items.forEach((it) => {
                        if (it?.text) chunks.push(it.text);
                        else if (it?.data) chunks.push(JSON.stringify(it.data, null, 2));
                    });
                } else if (prod?.text) {
                    chunks.push(prod.text);
                } else if (prod?.content) {
                    chunks.push(prod.content);
                } else if (prod) {
                    chunks.push(JSON.stringify(prod, null, 2));
                }
            });
        }
        const directItems = partnerTask.dataItems || partnerTask.data_items || [];
        directItems.forEach((it) => {
            if (it?.text) chunks.push(it.text);
            else if (it?.content) chunks.push(it.content);
            else if (it?.data) chunks.push(JSON.stringify(it.data, null, 2));
        });
        return chunks.filter(Boolean).join('\n\n').trim();
    }

    function formatPartnerSnapshotAsMarkdown(agentKey, partnerTask) {
        const raw = extractPartnerSnapshotText(partnerTask);
        if (!raw) return '';
        // 如果返回是 JSON 字符串，转成易读 Markdown 摘要
        if ((raw.startsWith('{') && raw.endsWith('}')) || (raw.startsWith('[') && raw.endsWith(']'))) {
            try {
                const parsed = JSON.parse(raw);
                const list = Array.isArray(parsed)
                    ? parsed
                    : (parsed.artifacts || parsed.products || parsed.items || parsed.results || null);
                if (Array.isArray(list) && list.length > 0) {
                    const heading = agentKey === 'collection' ? '## 藏品管理智能体实况返回' : '## 文创开发智能体实况返回';
                    const rows = list.map((item, idx) => {
                        const name = item.name || item.title || item.artifact_name || item.product_name || `条目 ${idx + 1}`;
                        const id = item.artifact_id || item.product_id || item.id || '';
                        const extra = [
                            item.dynasty || item.era,
                            item.category,
                            item.material,
                            item.price !== undefined ? `参考价 ${item.price}` : '',
                            item.sale_status || item.status,
                        ].filter(Boolean).join(' · ');
                        const desc = item.design_concept || item.description || item.summary || item.features || '';
                        return `- **${name}**${id ? `（\`${id}\`）` : ''}${extra ? `：${extra}` : ''}${desc ? `\n  ${desc}` : ''}`;
                    });
                    return `${heading}\n\n${rows.join('\n')}`;
                }
            } catch {
                // fall through to raw text
            }
        }
        return raw;
    }

    function extractShortDonePill(agentKey, text, fallbackLabel) {
        const s = String(text || '');
        if (agentKey === 'collection') {
            const artIds = new Set(s.match(/ART-\d+|SONG-\d+/gi) || []);
            if (artIds.size > 0) return `已选出 ${artIds.size} 件`;
            const m = s.match(/([3-6])\s*件/);
            if (m) return `已选出 ${m[1]} 件`;
        }
        if (agentKey === 'creative') {
            const prodIds = new Set(s.match(/PROD-\d+/gi) || []);
            if (prodIds.size > 0) return `已定 ${prodIds.size} 款文创`;
            const totalM = s.match(/(?:合计|小计|总计)[^\d\n]{0,6}([\d,]+(?:\.\d+)?\s*(?:万元|元))/);
            if (totalM) return `估算 ${totalM[1]}`;
        }
        return fallbackLabel;
    }

    // =========================================================================
    // 流光金珠轨迹渲染（支持单路与双路/多路并行流光动画！）
    // =========================================================================
    let beadAnimRaf = null;
    let beadPhase = 0;

    function renderActiveBeadFlow(activeAgentsInput) {
        if (beadAnimRaf) {
            cancelAnimationFrame(beadAnimRaf);
            beadAnimRaf = null;
        }
        els.activeFlowLayer.innerHTML = '';

        const activeAgents = Array.isArray(activeAgentsInput)
            ? activeAgentsInput.filter(Boolean)
            : (activeAgentsInput ? [activeAgentsInput] : []);

        SATELLITE_AGENTS.forEach((agent) => {
            const pathEl = document.getElementById(`edge-${agent}`);
            if (!pathEl) return;
            pathEl.classList.remove('is-active', 'is-done', 'is-waiting');
            if (activeAgents.includes(agent)) {
                pathEl.classList.add('is-active');
            } else {
                const nodeEl = document.getElementById(`node-${agent}`);
                if (nodeEl?.classList.contains('is-done')) {
                    pathEl.classList.add('is-done');
                } else {
                    pathEl.classList.add('is-waiting');
                }
            }
        });

        if (activeAgents.length === 0) return;

        const ns = 'http://www.w3.org/2000/svg';
        const beadCount = 10;
        const tracks = [];

        activeAgents.forEach((agent) => {
            const pathEl = document.getElementById(`edge-${agent}`);
            if (!pathEl || typeof pathEl.getTotalLength !== 'function') return;
            const totalLen = pathEl.getTotalLength();

            const beads = [];
            for (let i = 0; i < beadCount; i++) {
                const circle = document.createElementNS(ns, 'circle');
                circle.setAttribute('class', 'flow-bead');
                els.activeFlowLayer.appendChild(circle);
                beads.push(circle);
            }

            const arrowOffset = Math.min(20, totalLen * 0.1);
            const endPt = pathEl.getPointAtLength(Math.max(0, totalLen - arrowOffset));
            const prevPt = pathEl.getPointAtLength(Math.max(0, totalLen - arrowOffset - 14));
            const angleDeg = (Math.atan2(endPt.y - prevPt.y, endPt.x - prevPt.x) * 180) / Math.PI;

            const arrow = document.createElementNS(ns, 'polygon');
            arrow.setAttribute('points', '-9,-5.5 3,0 -9,5.5 -6,0');
            arrow.setAttribute('class', 'flow-arrow');
            arrow.setAttribute('transform', `translate(${endPt.x.toFixed(1)}, ${endPt.y.toFixed(1)}) rotate(${angleDeg.toFixed(1)})`);
            els.activeFlowLayer.appendChild(arrow);

            tracks.push({ pathEl, totalLen, beads });
        });

        if (tracks.length === 0) return;

        function tick() {
            beadPhase = (beadPhase + 0.0085) % 1;
            tracks.forEach(({ pathEl, totalLen, beads }) => {
                for (let i = 0; i < beadCount; i++) {
                    const t = (i / beadCount + beadPhase) % 1;
                    const dist = totalLen * (0.1 + t * 0.76);
                    const pt = pathEl.getPointAtLength(dist);
                    const edgeFade = Math.sin(t * Math.PI);
                    const r = 3.1 + edgeFade * 2.1;
                    beads[i].setAttribute('cx', pt.x.toFixed(1));
                    beads[i].setAttribute('cy', pt.y.toFixed(1));
                    beads[i].setAttribute('r', r.toFixed(2));
                    beads[i].setAttribute('opacity', (0.35 + edgeFade * 0.65).toFixed(2));
                }
            });
            beadAnimRaf = requestAnimationFrame(tick);
        }
        tick();
    }

    // =========================================================================
    // 核心 UI 渲染函数
    // =========================================================================
    function computeNodeStates() {
        const pipeline = getPipeline();
        const total = pipeline.length;
        const curStepMeta = pipeline[Math.min(appState.currentStep, total) - 1] || pipeline[0];
        const isAllComplete = appState.currentStep > total || (appState.isRealSession && appState.currentStep === total && !appState.isRunning && Boolean(appState.stepOutputs[total]));

        const states = {
            hub: {
                status: appState.isRunning ? 'active' : (isAllComplete ? 'done' : 'active'),
                pillText: appState.isRunning
                    ? (appState.nodeOverrides?._hubPill || curStepMeta.hubPill)
                    : (isAllComplete ? '全案已整合' : curStepMeta.hubPill),
                label: appState.scenario === 'museum_hot_post' ? '运营助手' : '策展助手',
            },
            collection: { status: 'waiting', pillText: '等待藏品检索', label: '藏品管理' },
            operation: {
                status: 'waiting',
                pillText: appState.scenario === 'museum_hot_post' ? '等待热点洞察' : '等待观众分析',
                label: appState.scenario === 'museum_hot_post' ? '热点洞察' : '运营宣传',
            },
            creative: { status: 'waiting', pillText: '等待文创策划', label: '文创开发' },
            exhibition: {
                status: 'waiting',
                pillText: appState.scenario === 'museum_hot_post' ? '等待推文成稿' : '等待展品清单',
                label: appState.scenario === 'museum_hot_post' ? '推文排版' : '展陈设计',
            },
        };

        // 按已完成步骤与真实产出填充状态
        pipeline.forEach((item) => {
            const out = appState.stepOutputs[item.step];
            if (out && (item.step < appState.currentStep || !appState.isRunning)) {
                if (item.step === appState.currentStep && !appState.isRealSession && !isAllComplete) {
                    // 首屏初始设计稿视觉态：当前步骤保持高亮流光
                    states[item.agent].status = 'active';
                    states[item.agent].pillText = item.agentActivePill;
                } else {
                    states[item.agent].status = out.isError ? 'error' : 'done';
                    states[item.agent].pillText = out.donePill || item.agentDonePill;
                }
            } else if (item.step === appState.currentStep && appState.isRunning) {
                states[item.agent].status = 'active';
                states[item.agent].pillText = item.agentActivePill;
            }
        });

        // 实时后端运行态覆盖（支持多节点同时活跃）
        if (appState.nodeOverrides) {
            SATELLITE_AGENTS.forEach((agent) => {
                if (appState.nodeOverrides[agent]) {
                    Object.assign(states[agent], appState.nodeOverrides[agent]);
                }
            });
            if (appState.nodeOverrides._hubPill) {
                states.hub.pillText = appState.nodeOverrides._hubPill;
            }
        }

        let activeAgents = [];
        if (appState.nodeOverrides?._activeAgents) {
            activeAgents = appState.nodeOverrides._activeAgents;
        } else if (appState.isRunning) {
            activeAgents = [curStepMeta.agent];
        } else if (!appState.isRealSession && !isAllComplete) {
            activeAgents = [curStepMeta.agent];
        }

        const primaryBubbleTarget = appState.nodeOverrides?._bubbleTarget || activeAgents[0] || null;
        const bubbleText = appState.nodeOverrides?._bubble || (primaryBubbleTarget ? curStepMeta.bubble : '');

        return { states, activeAgents, primaryBubbleTarget, bubbleText, curStepMeta };
    }

    function setPillDom(pillEl, status, text) {
        if (!pillEl) return;
        pillEl.className = `status-pill pill-${status}`;
        let iconHtml = '';
        if (status === 'active') {
            iconHtml = '<span class="spinner-dots" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i></span>';
        } else if (status === 'done') {
            iconHtml = '<span class="check-circle" aria-hidden="true">✓</span>';
        } else if (status === 'error') {
            iconHtml = '<span class="check-circle" style="background:#b53429" aria-hidden="true">!</span>';
        } else {
            iconHtml = '<span class="wait-dot" aria-hidden="true"></span>';
        }
        pillEl.innerHTML = `${iconHtml}<span class="pill-text">${escapeHtml(text)}</span>`;
    }

    function updateSealCharacters(chars) {
        const texts = els.vermilionSeal?.querySelectorAll('text');
        if (!texts || texts.length < 4) return;
        for (let i = 0; i < 4; i++) {
            texts[i].textContent = chars[i] || '雅';
        }
    }

    function updateSubtitleText() {
        if (appState.isRunning) {
            const sec = Math.max(0, Math.floor((Date.now() - appState.runStartMs) / 1000));
            const phase = appState.runPhaseText || 'ACPs 智能体实时协作中';
            els.collabSubtitleText.textContent = `${phase} · ${sec}s`;
            return;
        }
        if (appState.pendingClarification) {
            els.collabSubtitleText.textContent = '等待馆方补充信息 · 请在下方回复';
            return;
        }
        const base = appState.scenario === 'museum_hot_post' ? '热点推文协作' : '智能体协作';
        if (appState.backendOnline && shouldUseLiveBackend()) {
            els.collabSubtitleText.textContent = appState.isRealSession ? `${base} · ACPs 实况` : `${base} · 后端已就绪`;
        } else {
            els.collabSubtitleText.textContent = base;
        }
    }

    function renderGraph() {
        const { states, activeAgents, primaryBubbleTarget, bubbleText } = computeNodeStates();

        // 左上角固定展示系统品牌名与印章（具体展览/推文主题仍保留在历史记录与方案文档中）
        els.exhibitionTitle.textContent = '博物馆智能体系统';
        updateSealCharacters(['博', '雅', '物', '集']);
        els.hubLabel.textContent = states.hub.label;
        els.collabLiveDot.classList.toggle('is-running', appState.isRunning || activeAgents.length > 0);
        updateSubtitleText();

        setPillDom(els.pillHub, states.hub.status, states.hub.pillText);

        SATELLITE_AGENTS.forEach((agent) => {
            const nodeEl = document.getElementById(`node-${agent}`);
            const pillEl = document.getElementById(`pill-${agent}`);
            const labelEl = document.getElementById(`label-${agent}`);
            const st = states[agent];
            if (!nodeEl) return;

            nodeEl.classList.remove('is-active', 'is-done', 'is-waiting', 'is-selected', 'is-error');
            nodeEl.classList.add(`is-${st.status}`);
            if (appState.selectedAgent === agent) {
                nodeEl.classList.add('is-selected');
            }
            if (labelEl) labelEl.textContent = st.label;
            setPillDom(pillEl, st.status, st.pillText);
        });

        if (primaryBubbleTarget && bubbleText) {
            els.dispatchBubble.classList.remove('hidden');
            els.dispatchBubble.dataset.target = primaryBubbleTarget;
            els.dispatchBubbleText.textContent = bubbleText;
        } else {
            els.dispatchBubble.classList.add('hidden');
        }

        renderActiveBeadFlow(activeAgents);
    }

    function renderRightPanel() {
        const pipeline = getPipeline();
        const total = pipeline.length;
        const viewStep = Math.max(1, Math.min(appState.selectedStep, total));
        const stepMeta = pipeline[viewStep - 1];

        // 进度条随当前查看的步骤实时切换（运行中查看当前执行步时显示半步推进态）
        const isViewingRunningStep = appState.isRunning && viewStep === appState.currentStep;
        const progressStep = isViewingRunningStep ? Math.max(0.5, viewStep - 0.5) : viewStep;
        const pct = Math.min(100, Math.max(0, Math.round((progressStep / total) * 100)));

        els.stageStepLabel.textContent = `第 ${viewStep} 步 · ${stepMeta.stepName}`;
        els.progressFill.style.width = `${pct}%`;
        els.progressPct.textContent = `${pct}%`;
        els.progressTrack.setAttribute('aria-valuenow', String(pct));

        els.prevStepBtn.disabled = viewStep <= 1;
        els.nextStepBtn.disabled = viewStep >= total;

        const nextStepIndex = Math.min(appState.currentStep + 1, total);
        const nextMeta = pipeline[nextStepIndex - 1];
        if (els.quickAdvanceHint) {
            els.quickAdvanceHint.textContent = appState.currentStep < total
                ? `${shouldUseLiveBackend() ? '真实调用后端' : '推进'}第 ${nextStepIndex} 步：${nextMeta.stepName}`
                : '当前已完成全部阶段，可查看方案长卷或发起新策展';
        }

        const data = appState.stepOutputs[viewStep];
        if (!data) {
            const isCurrentlyWorking = appState.isRunning && appState.currentStep === viewStep;
            els.stageDeliverable.innerHTML = `
                <h3 class="deliverable-title">${escapeHtml(stepMeta.stepName)}</h3>
                <p class="deliverable-subtitle">${escapeHtml(stepMeta.partnerDisplay)} · ${isCurrentlyWorking ? '正在调度执行' : '待执行'}</p>
                <hr class="deliverable-divider" />
                ${isCurrentlyWorking
                    ? `<div class="deliverable-live-banner"><span class="spinner-dots" style="filter:invert(0.7)" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i></span><span>正在通过 ACPs 协议调用「${escapeHtml(stepMeta.partnerDisplay)}」，请稍候…</span></div>`
                    : `<p class="deliverable-text">${escapeHtml(stepMeta.taskPrompt)}</p>`
                }
            `;
            els.primaryCtaBtn.textContent = isCurrentlyWorking ? '正在协同执行…' : `执行第 ${viewStep} 步`;
            els.primaryCtaBtn.dataset.mode = 'run-step';
            els.primaryCtaBtn.disabled = isCurrentlyWorking;
            return;
        }

        els.primaryCtaBtn.disabled = false;
        let html = `
            <h3 class="deliverable-title">${escapeHtml(data.title)}</h3>
            <p class="deliverable-subtitle">${escapeHtml(data.subtitle)}</p>
        `;

        if (data.isClarification) {
            html += `<div class="deliverable-live-banner is-clarification"><span>智能体需要馆方补充信息，请在左下角输入框直接回复。</span></div>`;
        } else if (data.isError) {
            html += `<div class="deliverable-live-banner is-error"><span>本步返回异常，可点击下方按钮或输入框重试。</span></div>`;
        }

        if (data.isLiveResult && data.markdown) {
            // 真实后端产出：直接呈现排版清爽的宣纸 Markdown 成果，绝不丢失真实细节
            if (data.highlightTotal) {
                html += `<hr class="deliverable-divider" />`;
                html += `<p class="deliverable-total">${escapeHtml(data.highlightTotal)}</p>`;
            }
            html += `<hr class="deliverable-divider" />`;
            html += `<div class="deliverable-live-stream">${renderMarkdown(data.markdown)}</div>`;
        } else if (Array.isArray(data.sections) && data.sections.length > 0) {
            data.sections.forEach((sec) => {
                html += '<hr class="deliverable-divider" />';
                html += `<section class="deliverable-section">`;
                if (sec.heading) html += `<h4 class="deliverable-section-title">${escapeHtml(sec.heading)}</h4>`;
                if (sec.text) html += `<p class="deliverable-text">${escapeHtml(sec.text)}</p>`;
                if (sec.formula) html += `<p class="deliverable-formula">${escapeHtml(sec.formula)}</p>`;
                if (sec.total) html += `<p class="deliverable-total">${escapeHtml(sec.total)}</p>`;
                html += '</section>';
            });
        } else if (data.markdown) {
            html += '<hr class="deliverable-divider" />';
            html += `<div class="deliverable-live-stream">${renderMarkdown(data.markdown)}</div>`;
        }

        els.stageDeliverable.innerHTML = html;
        els.primaryCtaBtn.textContent = data.isLiveResult ? '查看详稿与协议实况' : (stepMeta.ctaLabel || '查看详情');
        els.primaryCtaBtn.dataset.mode = 'detail';
    }

    function buildCombinedPlanMarkdown() {
        if (appState.scenario === 'museum_curation' && appState.finalPlan) {
            return appState.finalPlan;
        }
        const pipeline = getPipeline();
        const header = appState.scenario === 'museum_hot_post'
            ? `# ${appState.exhibitionTitle}\n\n> 馆方推文需求：${appState.requirement}\n\n`
            : `# ${appState.exhibitionTitle} · 主题展览策划与实施方案\n\n> 馆方办展需求：${appState.requirement}  \n> 数据来源：${appState.isRealSession ? 'ACPs 多智能体实时协作产出' : '示例预置（发送需求即可实时生成）'}\n\n`;

        if (appState.scenario === 'museum_hot_post' && appState.stepOutputs[4]?.markdown) {
            return appState.stepOutputs[4].markdown;
        }

        const parts = [header];
        pipeline.forEach((meta) => {
            const out = appState.stepOutputs[meta.step];
            if (out && out.markdown) {
                parts.push(out.markdown);
            }
        });
        return parts.join('\n\n---\n\n');
    }

    function renderPlanView() {
        const pipeline = getPipeline();
        const curStepMeta = pipeline[Math.min(appState.currentStep, pipeline.length) - 1];
        els.planModeBadge.textContent = appState.scenario === 'museum_hot_post'
            ? (appState.isRealSession ? 'ACPs 实况推文草稿' : '公众号推文草稿')
            : (appState.finalPlan ? '策展整合《实施方案》' : (appState.isRealSession ? 'ACPs 实况策展长卷' : '策展方案长卷'));
        els.planUpdatedText.textContent = appState.finalPlan
            ? '已由 run_museum_demo 大模型整合生成完整方案（同步写入 museum_demo_run.log）'
            : `当前已同步至第 ${Math.min(appState.currentStep, pipeline.length)} 步 · ${curStepMeta.stepName}`;
        els.planMarkdownBody.innerHTML = renderMarkdown(buildCombinedPlanMarkdown());
    }

    function renderAll() {
        renderGraph();
        renderRightPanel();
        if (appState.view === 'plan') {
            renderPlanView();
        }
        updateConnectionUi();
    }

    // =========================================================================
    // 设计稿 / 阶段详情与 ACPs 协议实况模态框
    // =========================================================================
    function renderLotusBlueprintHtml(data) {
        return `
            <div class="blueprint-grid">
                <div class="blueprint-sketch">
                    <svg viewBox="0 0 200 186" width="188" height="175" fill="none" xmlns="http://www.w3.org/2000/svg" aria-label="莲瓣茶盏器型线稿">
                        <line x1="36" y1="24" x2="164" y2="24" stroke="#b99c62" stroke-width="1" stroke-dasharray="3 3"/>
                        <text x="100" y="18" text-anchor="middle" fill="#6f644f" font-size="10.5" font-family="serif">口径 Ø 8.6 cm</text>
                        <defs>
                            <linearGradient id="celadonCup" x1="40" y1="36" x2="160" y2="128" gradientUnits="userSpaceOnUse">
                                <stop offset="0%" stop-color="#c3dcd4"/>
                                <stop offset="48%" stop-color="#98bfb3"/>
                                <stop offset="100%" stop-color="#6c9a8c"/>
                            </linearGradient>
                            <linearGradient id="celadonSaucer" x1="22" y1="126" x2="178" y2="156" gradientUnits="userSpaceOnUse">
                                <stop offset="0%" stop-color="#b9d6cd"/>
                                <stop offset="100%" stop-color="#76a395"/>
                            </linearGradient>
                        </defs>
                        <path d="M40 46 C48 34, 62 34, 70 43 C80 32, 92 32, 100 41 C108 32, 120 32, 130 43 C138 34, 152 34, 160 46
                                 C156 88, 136 116, 122 122 L78 122 C64 116, 44 88, 40 46 Z"
                              fill="url(#celadonCup)" stroke="#235c49" stroke-width="1.4"/>
                        <path d="M40 46 C48 34, 62 34, 70 43 C80 32, 92 32, 100 41 C108 32, 120 32, 130 43 C138 34, 152 34, 160 46"
                              stroke="#dfb353" stroke-width="2.6" stroke-linecap="round"/>
                        <path d="M70 43 C72 78, 80 104, 86 121 M100 41 V121 M130 43 C128 78, 120 104, 114 121"
                              stroke="#f4f8f5" stroke-width="1.1" opacity="0.72"/>
                        <path d="M78 122 L82 131 H118 L122 122" fill="#82aca0" stroke="#235c49" stroke-width="1.2"/>
                        <path d="M22 134 C46 125, 154 125, 178 134 C166 148, 140 154, 100 154 C60 154, 34 148, 22 134 Z"
                              fill="url(#celadonSaucer)" stroke="#235c49" stroke-width="1.4"/>
                        <path d="M22 134 C46 125, 154 125, 178 134" stroke="#dfb353" stroke-width="2.2" stroke-linecap="round"/>
                        <ellipse cx="100" cy="133" rx="28" ry="6" fill="#6d998b" opacity="0.35"/>
                        <line x1="22" y1="168" x2="178" y2="168" stroke="#b99c62" stroke-width="1" stroke-dasharray="3 3"/>
                        <text x="100" y="182" text-anchor="middle" fill="#6f644f" font-size="10.5" font-family="serif">盏托 Ø 12.4 cm · 通高 7.4 cm</text>
                    </svg>
                    <div class="blueprint-caption">北宋汝窑温碗十瓣弧线转译正视图</div>
                </div>
                <div>
                    <h4 class="deliverable-section-title" style="margin-top:0">设计构思</h4>
                    <p class="deliverable-text">${escapeHtml(data.sections[0]?.text || '')}</p>
                    <div class="swatch-row">
                        <span class="swatch-chip"><span class="swatch-dot" style="background:#8eb9ac"></span>宋韵天青釉 · 1310℃ 还原烧</span>
                        <span class="swatch-chip"><span class="swatch-dot" style="background:#deb352"></span>口沿手工真金描边</span>
                    </div>
                    <table class="spec-table">
                        <tr><th>关联文物</th><td>SONG-001 汝窑天青釉莲花式温碗</td></tr>
                        <tr><th>材质工艺</th><td>${escapeHtml(data.sections[1]?.text || '')}</td></tr>
                        <tr><th>规格容量</th><td>茶盏 Ø8.6×6.2cm（160ml）+ 同形盏托 Ø12.4cm</td></tr>
                        <tr><th>试制估算</th><td><strong style="color:#124532;font-size:15px;">${escapeHtml(data.sections[2]?.formula || '')} · ${escapeHtml(data.sections[2]?.total || '')}</strong></td></tr>
                    </table>
                </div>
            </div>
        `;
    }

    function openDetailModal(stepNum = appState.selectedStep) {
        const pipeline = getPipeline();
        const total = pipeline.length;
        const clamped = Math.max(1, Math.min(stepNum, total));
        appState.selectedStep = clamped;
        const meta = pipeline[clamped - 1];
        const data = appState.stepOutputs[clamped];

        els.detailModalBadge.textContent = `第 ${clamped} 步 / 共 ${total} 步 · ${meta.stepName}`;
        els.detailModalTitle.textContent = data ? `${data.title} · 阶段详览` : `${meta.stepName} · 阶段详览`;

        let bodyHtml = '';
        if (data?.trace) {
            const tr = data.trace;
            bodyHtml += `
                <div class="acps-trace-bar">
                    <span><strong>会话</strong> <code>${escapeHtml(tr.sessionId || '—')}</code></span>
                    ${tr.partnerNames ? `<span><strong>调度智能体</strong> <code>${escapeHtml(tr.partnerNames)}</code></span>` : ''}
                    ${tr.partnerAics ? `<span><strong>Partner AIC</strong> <code>${escapeHtml(tr.partnerAics)}</code></span>` : ''}
                    ${tr.elapsedSec !== undefined ? `<span><strong>耗时</strong> <code>${tr.elapsedSec}s</code></span>` : ''}
                    ${tr.scenario ? `<span><strong>场景路由</strong> <code>${escapeHtml(tr.scenario)}</code></span>` : ''}
                </div>
            `;
        }

        if (data?.isLotusBlueprint && !data?.isLiveResult) {
            bodyHtml += renderLotusBlueprintHtml(data);
        } else if (data?.markdown) {
            bodyHtml += `<div class="plan-markdown-body" style="padding:0">${renderMarkdown(data.markdown)}</div>`;
        } else {
            bodyHtml += `<p class="deliverable-text">当前步骤尚未生成详细内容，可点击下方按钮调用 ACPs 后端执行。</p>`;
        }

        if (data?.rawPartnerText) {
            bodyHtml += `
                <details class="partner-raw-box">
                    <summary>查看 Partner 智能体原始返回快照（AIP Snapshot）</summary>
                    <pre>${escapeHtml(data.rawPartnerText)}</pre>
                </details>
            `;
        }

        els.detailModalBody.innerHTML = bodyHtml;

        els.modalStepDots.innerHTML = '';
        pipeline.forEach((p) => {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'step-dot-btn';
            if (appState.stepOutputs[p.step]) btn.classList.add('is-done');
            if (p.step === clamped) btn.classList.add('is-current');
            btn.textContent = String(p.step);
            btn.title = `第 ${p.step} 步 · ${p.stepName}`;
            btn.addEventListener('click', () => {
                appState.selectedStep = p.step;
                appState.selectedAgent = p.agent;
                renderAll();
                openDetailModal(p.step);
            });
            els.modalStepDots.appendChild(btn);
        });

        if (clamped < total) {
            els.modalNextStepBtn.textContent = shouldUseLiveBackend() && appState.scenario === 'museum_curation'
                ? `真实执行第 ${clamped + 1} 步`
                : `查看第 ${clamped + 1} 步`;
        } else {
            els.modalNextStepBtn.textContent = '切换方案长卷';
        }
        els.detailModalBackdrop.classList.remove('hidden');
    }

    function closeDetailModal() {
        els.detailModalBackdrop.classList.add('hidden');
    }

    // =========================================================================
    // 历史记录持久化
    // =========================================================================
    function loadHistory() {
        try {
            const raw = localStorage.getItem(STORAGE_KEY);
            if (raw) {
                const parsed = JSON.parse(raw);
                if (Array.isArray(parsed) && parsed.length > 0) {
                    appState.history = parsed;
                    return;
                }
            }
        } catch {
            // ignore
        }
        appState.history = [
            {
                id: 'demo_song_aesthetics',
                scenario: 'museum_curation',
                title: '宋代生活美学',
                sealChars: ['宋', '雅', '韵', '集'],
                requirement: appState.requirement,
                currentStep: 4,
                isRealSession: false,
                updatedAt: '示例样板',
                stepOutputs: createSongCurationSampleSteps(),
                stepRelays: {},
            },
        ];
    }

    function saveCurrentToHistory() {
        const now = new Date();
        const stamp = `今天 ${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
        const entry = {
            id: appState.sessionId || `sess_${Date.now()}`,
            scenario: appState.scenario,
            title: appState.exhibitionTitle,
            sealChars: appState.sealChars,
            requirement: appState.requirement,
            currentStep: appState.currentStep,
            isRealSession: appState.isRealSession,
            updatedAt: appState.isRealSession ? `${stamp} · 实况` : stamp,
            stepOutputs: appState.stepOutputs,
            stepRelays: appState.stepRelays,
            finalPlan: appState.finalPlan || '',
        };
        const idx = appState.history.findIndex((h) => h.id === entry.id);
        if (idx >= 0) appState.history[idx] = entry;
        else appState.history.unshift(entry);
        appState.history = appState.history.slice(0, 20);
        try {
            localStorage.setItem(STORAGE_KEY, JSON.stringify(appState.history));
        } catch {
            // ignore quota
        }
    }

    function renderHistoryDrawer() {
        els.historyList.innerHTML = '';
        appState.history.forEach((item) => {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'history-card' + (item.id === appState.sessionId ? ' is-current' : '');
            const total = item.scenario === 'museum_hot_post' ? 4 : 8;
            const doneSteps = Object.keys(item.stepOutputs || {}).length;
            const pct = Math.min(100, Math.round((Math.min(doneSteps || item.currentStep, total) / total) * 100));
            btn.innerHTML = `
                <div class="history-card-top">
                    <span class="history-card-title">${escapeHtml(item.title)}</span>
                    <span class="history-card-tag">${item.scenario === 'museum_hot_post' ? '推文创作' : '展览策划'}</span>
                </div>
                <div class="history-card-meta">
                    <span>完成 ${pct}%（${Math.min(doneSteps || item.currentStep, total)}/${total} 步）</span>
                    <span>${escapeHtml(item.updatedAt)}</span>
                </div>
            `;
            btn.addEventListener('click', () => {
                restoreHistoryItem(item);
                closeHistoryDrawer();
            });
            els.historyList.appendChild(btn);
        });
    }

    function restoreHistoryItem(item) {
        stopActiveRun();
        appState.scenario = item.scenario;
        appState.exhibitionTitle = item.title;
        appState.sealChars = item.sealChars || deriveSealChars(item.title);
        appState.requirement = item.requirement;
        appState.currentStep = item.currentStep || 1;
        appState.selectedStep = Math.min(appState.currentStep, getPipeline().length);
        appState.isRealSession = Boolean(item.isRealSession);
        appState.stepOutputs = item.stepOutputs || {};
        appState.stepRelays = item.stepRelays || {};
        appState.finalPlan = item.finalPlan || '';
        // 兼容早期版本保存在历史记录里的原始日志式「热点洞察」，恢复时自动清洗为面向用户的洞察卡片
        if (
            appState.scenario === 'museum_hot_post'
            && appState.stepOutputs[1]?.markdown
            && appState.stepOutputs[1].markdown.includes('并行调度指令')
        ) {
            appState.stepOutputs[1] = buildUserFacingHotTopicInsight({
                userQuery: appState.requirement,
                planning: null,
                partnerTasks: null,
                rawDispatchText: appState.stepOutputs[1].markdown,
                articleMarkdown: appState.stepOutputs[4]?.markdown || '',
                trace: appState.stepOutputs[1].trace || appState.stepOutputs[4]?.trace || null,
            });
        }
        appState.sessionId = item.id;
        appState.pendingClarification = null;
        appState.pendingAudienceNeed = null;
        appState.nodeOverrides = null;

        const meta = getPipeline()[appState.selectedStep - 1];
        appState.selectedAgent = meta ? meta.agent : 'creative';
        syncScenarioTabsUi();
        renderAll();
        showToast(`已恢复「${item.title}」协作现场`);
    }

    function openHistoryDrawer() {
        renderHistoryDrawer();
        els.historyBackdrop.classList.remove('hidden');
        els.historyDrawer.classList.remove('hidden');
    }

    function closeHistoryDrawer() {
        els.historyBackdrop.classList.add('hidden');
        els.historyDrawer.classList.add('hidden');
    }

    // =========================================================================
    // 场景与视图切换
    // =========================================================================
    function syncScenarioTabsUi() {
        const isHotPost = appState.scenario === 'museum_hot_post';
        els.tabCuration.classList.toggle('is-active', !isHotPost);
        els.tabCuration.setAttribute('aria-selected', String(!isHotPost));
        els.tabHotPost.classList.toggle('is-active', isHotPost);
        els.tabHotPost.setAttribute('aria-selected', String(isHotPost));
        if (appState.pendingAudienceNeed) {
            els.composerInput.placeholder = '请补充目标观众（如：年轻游客 / 大学生 / 亲子家庭 / 历史爱好者）...';
        } else if (appState.pendingClarification) {
            els.composerInput.placeholder = '请回复智能体的补充询问...';
        } else {
            els.composerInput.placeholder = isHotPost
                ? '输入热点主题与目标受众，立即生成公众号推文...'
                : '输入办展需求或补充策展要求（如：宋代生活美学展，面向年轻观众，预算50万）...';
        }
    }

    function switchScenario(nextScenario) {
        if (nextScenario === appState.scenario) return;
        stopActiveRun();

        appState.scenarioCache[appState.scenario] = {
            exhibitionTitle: appState.exhibitionTitle,
            sealChars: appState.sealChars,
            requirement: appState.requirement,
            currentStep: appState.currentStep,
            selectedAgent: appState.selectedAgent,
            selectedStep: appState.selectedStep,
            isRealSession: appState.isRealSession,
            stepOutputs: appState.stepOutputs,
            stepRelays: appState.stepRelays,
            sessionId: appState.sessionId,
            activeTaskId: appState.activeTaskId,
            pendingClarification: appState.pendingClarification,
        };

        appState.scenario = nextScenario;
        appState.nodeOverrides = null;
        const cached = appState.scenarioCache[nextScenario];
        if (cached) {
            Object.assign(appState, cached);
        }
        syncScenarioTabsUi();
        renderAll();
    }

    function switchView(nextView) {
        appState.view = nextView;
        const isPlan = nextView === 'plan';
        els.viewCollabBtn.classList.toggle('is-active', !isPlan);
        els.viewCollabBtn.setAttribute('aria-selected', String(!isPlan));
        els.viewPlanBtn.classList.toggle('is-active', isPlan);
        els.viewPlanBtn.setAttribute('aria-selected', String(isPlan));
        els.collabView.classList.toggle('hidden', isPlan);
        els.planView.classList.toggle('hidden', !isPlan);
        if (isPlan) renderPlanView();
    }

    // =========================================================================
    // 运行态控制与真实 ACPs 异步轮询引擎
    // =========================================================================
    function setRunningUi(running, phaseText = '') {
        appState.isRunning = running;
        appState.runPhaseText = phaseText;
        els.composerSendBtn.classList.toggle('is-running', running);
        els.sendIcon.classList.toggle('hidden', running);
        els.stopIcon.classList.toggle('hidden', !running);
        els.composerSendBtn.title = running ? '停止当前协作' : '发送指令 (Enter)';

        if (appState.elapsedTimer) {
            clearInterval(appState.elapsedTimer);
            appState.elapsedTimer = null;
        }
        if (running) {
            appState.runStartMs = Date.now();
            appState.elapsedTimer = setInterval(updateSubtitleText, 1000);
        }
        renderGraph();
    }

    function stopActiveRun() {
        if (appState.pollTimer) {
            clearTimeout(appState.pollTimer);
            appState.pollTimer = null;
        }
        if (appState.abortController) {
            appState.abortController.abort();
            appState.abortController = null;
        }
        if (appState.activeJobId) {
            const jid = appState.activeJobId;
            appState.activeJobId = null;
            fetch(`/bridge/museum/jobs/${encodeURIComponent(jid)}/cancel`, { method: 'POST' }).catch(() => {});
        }
        if (appState.isRunning) {
            cancelLeaderTask(appState.sessionId);
            setRunningUi(false);
        }
    }

    function mapPartnerToAgentKey(partnerName, dimensions = []) {
        const text = `${partnerName || ''} ${(dimensions || []).join(' ')}`.toLowerCase();
        if (text.includes('藏品') || text.includes('collection') || text.includes('artifact')) return 'collection';
        if (text.includes('文创') || text.includes('creative')) return 'creative';
        if (text.includes('展陈') || text.includes('exhibition') || text.includes('layout')) return 'exhibition';
        return 'operation';
    }

    function mapPartnerStateToUi(rawState, agentKey, snapshotText = '') {
        const s = String(rawState || '').toLowerCase();
        if (s === 'completed') {
            return { status: 'done', label: extractShortDonePill(agentKey, snapshotText, '产出已完成') };
        }
        if (s === 'failed' || s === 'rejected' || s === 'canceled') {
            return { status: 'error', label: '调用异常' };
        }
        if (s === 'awaiting-input' || s === 'input-required') {
            return { status: 'active', label: '等待馆方补充' };
        }
        if (s === 'awaiting-completion') {
            return { status: 'active', label: '核验成果中' };
        }
        if (s === 'working') {
            return { status: 'active', label: '智能体执行中' };
        }
        if (s === 'accepted' || s === 'submitted') {
            return { status: 'active', label: '已接单处理' };
        }
        return { status: 'waiting', label: '待命' };
    }

    /**
     * 按二级标题关键词从真实推文/报告中拆分对应章节（用于在 lastSnapshot 为 null 时自动填充对应智能体节点）
     */
    function extractMarkdownSection(markdown, keywordRegex) {
        const lines = String(markdown || '').split('\n');
        let capturing = false;
        const collected = [];
        for (const ln of lines) {
            if (/^##\s+/.test(ln)) {
                if (capturing) break;
                if (keywordRegex.test(ln)) {
                    capturing = true;
                    collected.push(ln);
                }
            } else if (capturing) {
                collected.push(ln);
            }
        }
        return collected.join('\n').trim();
    }

    /**
     * 将推文场景 LLM-2 规划与成稿开篇提炼为面向馆方用户的「热点洞察」结构化卡片，
     * 避免直接把内部 subQuery / completed 状态码当作正文展示。
     */
    function buildUserFacingHotTopicInsight({ userQuery, planning, partnerTasks, rawDispatchText = '', articleMarkdown = '', trace = null }) {
        const allSubQueries = [];
        let topic = '';
        let keywords = [];

        if (planning?.selectedPartners) {
            Object.values(planning.selectedPartners).forEach((arr) => {
                (arr || []).forEach((s) => {
                    if (s.instructionData?.topic && !topic) topic = String(s.instructionData.topic).trim();
                    if (Array.isArray(s.instructionData?.keywords) && s.instructionData.keywords.length > 0 && keywords.length === 0) {
                        keywords = s.instructionData.keywords.map((k) => String(k).trim()).filter(Boolean);
                    }
                    if (s.instructionText) allSubQueries.push(s.instructionText);
                });
            });
        }

        Object.values(partnerTasks || {}).forEach((pt) => {
            if (pt?.subQuery) allSubQueries.push(pt.subQuery);
        });
        if (rawDispatchText) allSubQueries.push(rawDispatchText);

        const joined = allSubQueries.join('\n');
        if (!topic) {
            const tm = joined.match(/推文主题[‘’'"「]([^‘’'"」\n]+)[’'"」]/);
            if (tm && tm[1]) topic = tm[1].trim();
        }
        if (keywords.length === 0) {
            const km = joined.match(/关键词\s*\[([^\]]+)\]/);
            if (km && km[1]) {
                keywords = km[1]
                    .split(/[,，、]/)
                    .map((k) => k.replace(/^[\s'"‘’“”]+|[\s'"‘’“”]+$/g, ''))
                    .filter(Boolean);
            }
        }

        // 提取自然语言目标受众与选题倾向（剔除系统返回字段指令）
        let audienceStrategy = '';
        const audMatch = joined.match(/((?:面向|目标受众为)[^。\n]+(?:[，,][^。\n]+)?)/);
        if (audMatch && audMatch[1]) {
            audienceStrategy = audMatch[1]
                .replace(/[，,]?\s*(?:请返回|返回产品|返回每件|查询相关).*$/, '')
                .trim();
            if (audienceStrategy && !/[。！!]$/.test(audienceStrategy)) audienceStrategy += '。';
        }

        // 从真实生成的推文开篇提取热点切入导语（去除演示声明 blockquote）
        let hookIntro = '';
        let articleTitle = '';
        if (articleMarkdown) {
            const lines = String(articleMarkdown).split('\n');
            const introParas = [];
            for (const rawLn of lines) {
                const ln = rawLn.trim();
                if (!ln) continue;
                if (ln.startsWith('# ') && !articleTitle) {
                    articleTitle = ln.slice(2).trim();
                    continue;
                }
                if (/^##\s+/.test(ln)) {
                    if (/导语|热点/.test(ln)) continue;
                    break;
                }
                if (ln.startsWith('>') || ln.startsWith('---') || ln.startsWith('![')) continue;
                introParas.push(ln.replace(/\*\*/g, ''));
                if (introParas.length >= 2) break;
            }
            hookIntro = introParas.join(' ');
        }

        const displayTopic = topic || extractTitleFromQuery(userQuery, '热点专题');
        const sections = [];
        sections.push({
            heading: '选题定位',
            text: `围绕「${displayTopic}」切入${userQuery ? `（馆方原始需求：${userQuery}）` : ''}。`,
        });
        if (keywords.length > 0) {
            sections.push({
                heading: '核心热词',
                text: keywords.join(' · '),
            });
        }
        if (audienceStrategy) {
            sections.push({
                heading: '受众与选品策略',
                text: audienceStrategy,
            });
        }
        if (hookIntro) {
            sections.push({
                heading: '热点切入导语',
                text: hookIntro,
            });
        }

        const mdParts = [`## 热点选题洞察：${displayTopic}`];
        if (articleTitle) mdParts.push(`**拟定推文标题**：${articleTitle}`);
        sections.forEach((sec) => {
            mdParts.push(`### ${sec.heading}\n${sec.text}`);
        });

        return {
            title: `${displayTopic} · 热点洞察`,
            subtitle: '运营助手 · 选题洞察',
            isLiveResult: false, // 使用精致的结构化宣纸分段卡片排版
            donePill: '热点已锁定',
            sections,
            markdown: mdParts.join('\n\n'),
            rawPartnerText: allSubQueries.filter(Boolean).join('\n\n---\n\n'),
            trace,
        };
    }

    function buildPrevRelayBlock(upToStep = null) {
        const nums = Object.keys(appState.stepRelays)
            .map(Number)
            .filter((n) => !Number.isNaN(n) && (upToStep === null || n < upToStep))
            .sort((a, b) => a - b);
        if (nums.length === 0) {
            // 若尚未有真实 stepRelays，但用户直接单步推进后续步骤，回退使用已有阶段摘要作上下文
            const fallbackNums = Object.keys(appState.stepOutputs)
                .map(Number)
                .filter((n) => !Number.isNaN(n) && (upToStep === null || n < upToStep) && appState.stepOutputs[n]?.markdown)
                .sort((a, b) => a - b);
            if (fallbackNums.length === 0) {
                return '（无前序结果，本步基于馆方原始需求执行）';
            }
            return fallbackNums
                .slice(-2)
                .map((n) => `### 第 ${n} 步\n${appState.stepOutputs[n].markdown}`)
                .join('\n\n');
        }
        const total = nums.length;
        return nums
            .map((stepNum, idx) => {
                const raw = appState.stepRelays[stepNum];
                if (idx >= total - 2) return raw;
                return `${raw.slice(0, 260).trim()}\n……（更早步骤，已精简）`;
            })
            .join('\n\n');
    }

    function buildStepCurationQuery(stepMeta, totalSteps) {
        const prevBlock = buildPrevRelayBlock(stepMeta.step);
        return [
            '【单步编排指令】',
            `step_number = ${stepMeta.step}`,
            `total_steps = ${totalSteps}`,
            `step_dimension = ${stepMeta.dimension}`,
            `step_skill = ${stepMeta.skill}`,
            `step_task = ${stepMeta.taskPrompt}`,
            '============================================================',
            '【馆方原始需求】',
            appState.requirement,
            '============================================================',
            '【前序结果（经策展 Leader 中转）】',
            prevBlock,
            '============================================================',
            '请只执行本步 step_task，产出结果后交回策展 Leader。',
        ].join('\n');
    }

    function parseLiveDeliverable(stepMeta, rawText, extra = {}) {
        const clean = String(rawText || '').trim();
        const lines = clean.split('\n').map((l) => l.trim()).filter(Boolean);
        // 抽取首标题（避开通用「本步产出」）
        let title = stepMeta.stepName;
        for (const ln of lines) {
            if (ln.startsWith('#')) {
                const t = ln.replace(/^#+\s*/, '').replace(/^[^\u4e00-\u9fa5A-Za-z0-9]+/, '').trim();
                if (t && !['本步产出', '本步结果'].includes(t)) {
                    title = t.length > 16 ? `${t.slice(0, 15)}…` : t;
                    break;
                }
            }
        }

        const totalMatch = clean.match(/(?:总体合计|合计|总预算|小计)[^\n\d]{0,8}(?:约\s*)?([\d,]+(?:[–-][\d,]+)?(?:\.\d+)?\s*(?:万元|元))/);
        const highlightTotal = totalMatch ? `合计 ${totalMatch[1]}` : '';

        return {
            title,
            subtitle: extra.subtitle || `${stepMeta.partnerDisplay} · ACPs 实时产出`,
            isLiveResult: true,
            isClarification: Boolean(extra.isClarification),
            isError: Boolean(extra.isError),
            donePill: extra.isError
                ? '执行异常'
                : extractShortDonePill(stepMeta.agent, clean, stepMeta.agentDonePill),
            highlightTotal,
            markdown: clean,
            rawPartnerText: extra.rawPartnerText || '',
            trace: extra.trace || null,
        };
    }

    /**
     * 核心：提交一次真实 ACPs 请求并实时轮询直到终态（final / clarification / error）
     */
    async function runLiveRound({ query, sessionId = null, activeTaskId = null, defaultAgent = 'operation', phaseLabel = '', onUpdate = null, signal }) {
        const startTime = Date.now();
        appState.runPhaseText = `${phaseLabel} · LLM-1 意图识别与编排中`;
        updateSubtitleText();

        const submitRes = await submitToLeader(query, sessionId, activeTaskId, signal);
        const realSessionId = submitRes.sessionId;
        const realTaskId = submitRes.activeTaskId;
        appState.sessionId = realSessionId;
        appState.activeTaskId = realTaskId;
        updateConnectionUi();

        let lastPartnerTasks = {};
        let lastLeaderRes = null;

        // 若 submit 直接返回终态，仍拉取一次 result 获取完整内容
        for (let attempt = 0; attempt < MAX_POLL_RETRIES; attempt++) {
            if (signal?.aborted) throw new Error('ABORTED');

            const leaderRes = await fetchLeaderResult(realSessionId, realTaskId, signal);
            lastLeaderRes = leaderRes;
            const activeTask = leaderRes.activeTask || {};
            const partnerTasks = activeTask.partnerTasks || {};
            const userResult = leaderRes.userResult || {};
            const taskStatus = String(activeTask.externalStatus || '').toLowerCase();

            if (Object.keys(partnerTasks).length > 0) {
                lastPartnerTasks = partnerTasks;
            }

            // 实时把后端真实 Partner 状态映射到 4 个画布节点 + 多路流光
            const overrides = {};
            const activeAgents = [];
            let firstBubble = '';
            let firstBubbleTarget = null;
            const activeNames = [];

            Object.entries(partnerTasks).forEach(([aic, pt]) => {
                const key = mapPartnerToAgentKey(pt.partnerName || pt.partner_name || aic, pt.dimensions);
                const snapText = extractPartnerSnapshotText(pt);
                const mapped = mapPartnerStateToUi(pt.state, key, snapText);
                overrides[key] = { status: mapped.status, pillText: mapped.label };
                if (mapped.status === 'active') {
                    if (!activeAgents.includes(key)) activeAgents.push(key);
                    activeNames.push(pt.partnerName || key);
                    if (!firstBubble && pt.subQuery) {
                        const firstLine = String(pt.subQuery).split('\n').map((l) => l.trim()).find(Boolean) || '';
                        firstBubble = firstLine.length > 18 ? `${firstLine.slice(0, 17)}…` : firstLine;
                        firstBubbleTarget = key;
                    }
                }
            });

            if (activeAgents.length > 0) {
                overrides._activeAgents = activeAgents;
                overrides._hubPill = activeAgents.length > 1 ? `并行调度 ${activeAgents.length} 智能体` : '已下发任务';
                appState.runPhaseText = `${phaseLabel} · 调用 ${activeNames.join(' + ')}`;
            } else if (taskStatus === 'running') {
                overrides._activeAgents = [defaultAgent];
                overrides._hubPill = '正在整合成果';
                appState.runPhaseText = `${phaseLabel} · LLM-6 正在汇总成果`;
            }

            if (firstBubble) {
                overrides._bubble = firstBubble;
                overrides._bubbleTarget = firstBubbleTarget;
            }

            appState.nodeOverrides = overrides;
            if (typeof onUpdate === 'function') {
                onUpdate(leaderRes, partnerTasks);
            }
            renderGraph();

            const resultType = userResult.type;
            const isTerminalStatus = ['completed', 'failed', 'cancelled'].includes(taskStatus);
            if (resultType === 'final' || resultType === 'clarification' || resultType === 'error' || (isTerminalStatus && !resultType)) {
                const items = userResult.dataItems || [];
                const texts = items.map((it) => it.text || it.content || '').filter(Boolean);
                const text = texts.join('\n\n') || (resultType === 'error' ? '任务执行失败，请查看 leader.log。' : '任务已完成。');

                const partnerNames = Object.values(lastPartnerTasks).map((p) => p.partnerName || p.partnerAic).filter(Boolean).join('、');
                const partnerAics = Object.keys(lastPartnerTasks).map((a) => (a.length > 26 ? `…${a.slice(-20)}` : a)).join(', ');
                const rawSnapshots = Object.entries(lastPartnerTasks)
                    .map(([aic, pt]) => {
                        const snap = extractPartnerSnapshotText(pt);
                        const header = `【${pt.partnerName || aic}】\nAIC: ${pt.partnerAic || aic}\nAIP Task: ${pt.aipTaskId || '—'}\n状态: ${pt.state || '—'}`;
                        const sub = pt.subQuery ? `\n下发指令:\n${pt.subQuery}` : '';
                        const body = snap ? `\n原始快照:\n${snap}` : '';
                        return header + sub + body;
                    })
                    .filter(Boolean)
                    .join('\n\n====================\n\n');

                const partnerValues = Object.values(lastPartnerTasks);
                const allPartnersRejectedOrFailed = partnerValues.length > 0
                    && partnerValues.every((p) => ['rejected', 'failed', 'canceled'].includes(String(p.state || '').toLowerCase()));

                return {
                    resultType: allPartnersRejectedOrFailed ? 'error' : (resultType || (taskStatus === 'failed' ? 'error' : 'final')),
                    text,
                    sessionId: realSessionId,
                    activeTaskId: realTaskId,
                    leaderRes: lastLeaderRes,
                    partnerTasks: lastPartnerTasks,
                    rawPartnerText: rawSnapshots,
                    trace: {
                        sessionId: realSessionId,
                        activeTaskId: realTaskId,
                        partnerNames: partnerNames || 'Leader 直接响应',
                        partnerAics,
                        scenario: leaderRes.expertScenario?.id || leaderRes.baseScenario?.id || '',
                        elapsedSec: Math.max(1, Math.round((Date.now() - startTime) / 1000)),
                    },
                };
            }

            await new Promise((resolve, reject) => {
                appState.pollTimer = setTimeout(resolve, POLL_INTERVAL);
                if (signal) {
                    signal.addEventListener('abort', () => {
                        clearTimeout(appState.pollTimer);
                        reject(new Error('ABORTED'));
                    }, { once: true });
                }
            });
        }
        throw new Error('后端轮询超时，请稍后重试');
    }

    // =========================================================================
    // 真实执行：通过 /bridge/museum/* 直接驱动 run_museum_demo.py（8步编排 + 最终整合）
    // =========================================================================
    async function executeBridgeCurationSteps(startStep, endStep, isFreshRun = false, stepTaskOverride = '') {
        stopActiveRun();
        const controller = new AbortController();
        appState.abortController = controller;
        const pipeline = CURATION_PIPELINE;

        if (isFreshRun) {
            appState.isRealSession = true;
            appState.stepOutputs = {};
            appState.stepRelays = {};
            appState.finalPlan = '';
            appState.pendingClarification = null;
            appState.pendingAudienceNeed = null;
        } else {
            appState.isRealSession = true;
        }

        // 构造传给桥接层的已有前序结果（兼容从示例状态单步推进）
        const relaysPayload = Object.assign({}, appState.stepRelays);
        if (Object.keys(relaysPayload).length === 0 && startStep > 1) {
            Object.entries(appState.stepOutputs).forEach(([k, v]) => {
                const n = Number(k);
                if (!Number.isNaN(n) && n < startStep && v?.markdown) {
                    relaysPayload[String(n)] = `### 第 ${n} 步\n${v.markdown}`;
                }
            });
        }

        setRunningUi(true, `桥接 run_museum_demo · 启动第 ${startStep} 步`);
        const firstMeta = pipeline[startStep - 1];
        appState.currentStep = startStep;
        appState.selectedStep = startStep;
        appState.selectedAgent = firstMeta.agent;
        appState.nodeOverrides = {
            _activeAgents: [firstMeta.agent],
            _bubbleTarget: firstMeta.agent,
            _bubble: stepTaskOverride ? (stepTaskOverride.length > 18 ? `${stepTaskOverride.slice(0, 17)}…` : stepTaskOverride) : firstMeta.bubble,
            _hubPill: firstMeta.hubPill,
            [firstMeta.agent]: { status: 'active', pillText: firstMeta.agentActivePill },
        };
        renderAll();

        try {
            const startResp = await fetch('/bridge/museum/start', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    need: appState.requirement,
                    mode: appState.mode,
                    startStep,
                    endStep,
                    existingRelays: relaysPayload,
                    stepTaskOverride: stepTaskOverride || '',
                    runFinalSummary: endStep >= pipeline.length,
                }),
                signal: controller.signal,
            });
            const startData = await startResp.json().catch(() => ({}));
            if (!startResp.ok || startData.error) {
                throw new Error(startData.error || `桥接启动失败 (HTTP ${startResp.status})`);
            }

            // 复刻 run_museum_demo._has_audience 校验：未指定目标观众时追问馆方
            if (startData.status === 'awaiting_audience') {
                appState.pendingAudienceNeed = {
                    need: startData.need || appState.requirement,
                    startStep,
                    endStep,
                    isFreshRun,
                };
                appState.stepOutputs[1] = {
                    title: '请补充目标观众人群',
                    subtitle: '运营宣传 · 前置校验',
                    isLiveResult: true,
                    isClarification: true,
                    donePill: '等待补充观众',
                    markdown: `## 未写明目标观众人群\n\n${startData.message}\n\n请在下方输入框直接回复目标受众（例如：**年轻游客**、**大学生**、**亲子家庭**），系统将立即从第 1 步开始 8 步编排。`,
                };
                appState.nodeOverrides = {
                    _activeAgents: ['operation'],
                    _bubbleTarget: 'operation',
                    _bubble: '请补充目标观众人群',
                    _hubPill: '等待馆方确认',
                    operation: { status: 'active', pillText: '待补充观众画像' },
                };
                setRunningUi(false);
                syncScenarioTabsUi();
                renderAll();
                els.composerInput.focus();
                showToast('请先在底部输入框补充目标观众人群', 3800);
                return;
            }

            const jobId = startData.jobId;
            appState.activeJobId = jobId;
            appState.sessionId = jobId;
            updateConnectionUi();

            const syncedDoneSteps = new Set();

            // 轮询 /bridge/museum/jobs/{jobId}，实时同步每步状态、Partner 状态与最终整合方案
            while (!controller.signal.aborted) {
                const pollResp = await fetch(`/bridge/museum/jobs/${encodeURIComponent(jobId)}`, {
                    method: 'GET',
                    headers: { Accept: 'application/json' },
                    signal: controller.signal,
                });
                const job = await pollResp.json().catch(() => ({}));
                if (!pollResp.ok || job.error) {
                    throw new Error(job.error || `查询桥接任务失败 (HTTP ${pollResp.status})`);
                }

                if (job.currentSessionId) {
                    appState.sessionId = job.currentSessionId;
                }
                if (job.phase) {
                    appState.runPhaseText = job.phase;
                }

                // 同步已完成或异常的步骤产出
                const jobSteps = job.steps || {};
                Object.entries(jobSteps).forEach(([stepKey, stObj]) => {
                    const num = Number(stepKey);
                    if (!Number.isNaN(num) && (stObj.status === 'completed' || stObj.status === 'error')) {
                        if (!syncedDoneSteps.has(num)) {
                            syncedDoneSteps.add(num);
                            const meta = pipeline[num - 1];
                            const isErr = stObj.status === 'error';
                            appState.stepOutputs[num] = parseLiveDeliverable(meta, stObj.text, {
                                isError: isErr,
                                rawPartnerText: stObj.rawPartnerText || '',
                                trace: {
                                    sessionId: stObj.sessionId,
                                    activeTaskId: stObj.activeTaskId,
                                    partnerNames: stObj.partnerNames,
                                    partnerAics: stObj.partnerAics,
                                    scenario: stObj.scenario,
                                    elapsedSec: stObj.elapsedSec,
                                },
                                subtitle: `${stObj.partnerNames || meta.partnerDisplay} · 耗时 ${stObj.elapsedSec || 1}s`,
                            });
                            if (!isErr && stObj.text) {
                                appState.stepRelays[num] = `### 第 ${num} 步 / 共 ${pipeline.length} 步\n${stObj.text}`;
                            }
                            appState.selectedStep = num;
                            appState.selectedAgent = meta.agent;
                            saveCurrentToHistory();
                            renderRightPanel();
                        }
                    }
                });

                // 同步当前运行步与实时 Partner 状态到画布
                const curNum = Math.max(1, Math.min(Number(job.currentStep || startStep), pipeline.length));
                const curMeta = pipeline[curNum - 1];
                appState.currentStep = curNum;

                if (job.status === 'summarizing') {
                    appState.nodeOverrides = {
                        _activeAgents: [],
                        _hubPill: '整合《实施方案》',
                        _bubble: '',
                    };
                } else if (job.status === 'running') {
                    const overrides = {};
                    const activeAgents = [];
                    let bubbleText = curMeta.bubble;
                    let bubbleTarget = curMeta.agent;

                    Object.entries(job.currentPartnerTasks || {}).forEach(([aic, pt]) => {
                        const key = mapPartnerToAgentKey(pt.partnerName || aic, pt.dimensions);
                        const mapped = mapPartnerStateToUi(pt.state, key, '');
                        overrides[key] = { status: mapped.status, pillText: mapped.label };
                        if (mapped.status === 'active') {
                            if (!activeAgents.includes(key)) activeAgents.push(key);
                            bubbleTarget = key;
                            if (pt.subQuery) {
                                const ln = String(pt.subQuery).split('\n').map((s) => s.trim()).find((s) => s && !s.startsWith('=') && !s.startsWith('【')) || '';
                                if (ln) bubbleText = ln.length > 18 ? `${ln.slice(0, 17)}…` : ln;
                            }
                        }
                    });
                    overrides._activeAgents = activeAgents.length > 0 ? activeAgents : [curMeta.agent];
                    overrides._bubbleTarget = bubbleTarget;
                    overrides._bubble = bubbleText;
                    overrides._hubPill = curMeta.hubPill;
                    appState.nodeOverrides = overrides;
                }

                renderGraph();
                updateConnectionUi();

                if (job.status === 'completed') {
                    appState.activeJobId = null;
                    if (job.finalPlan) {
                        appState.finalPlan = job.finalPlan;
                    }
                    appState.nodeOverrides = null;
                    saveCurrentToHistory();
                    renderAll();
                    showToast(
                        job.finalPlan
                            ? '8 步编排与《主题展览策划与实施方案》已整合完成（已写入 museum_demo_run.log）'
                            : `第 ${startStep}～${endStep} 步真实产出已更新`,
                        4200
                    );
                    return;
                }
                if (job.status === 'cancelled') {
                    appState.activeJobId = null;
                    showToast('已取消当前编排任务');
                    return;
                }
                if (job.status === 'failed') {
                    appState.activeJobId = null;
                    throw new Error(job.error || '编排执行失败');
                }

                await new Promise((resolve, reject) => {
                    appState.pollTimer = setTimeout(resolve, 1200);
                    controller.signal.addEventListener('abort', () => {
                        clearTimeout(appState.pollTimer);
                        reject(new Error('ABORTED'));
                    }, { once: true });
                });
            }
        } catch (err) {
            if (err.message !== 'ABORTED') {
                console.error('Bridge curation error:', err);
                showToast(`桥接执行失败：${err.message}`, 4200);
            }
        } finally {
            appState.activeJobId = null;
            appState.nodeOverrides = null;
            setRunningUi(false);
            renderAll();
        }
    }

    // =========================================================================
    // 真实执行：展览策划 8 步 / 单步 / 追问澄清（优先走 run_museum_demo 桥接，否则直连 Leader）
    // =========================================================================
    async function executeRealCurationSteps(startStep, endStep, isFreshRun = false, stepTaskOverride = '') {
        if (appState.bridgeAvailable) {
            await executeBridgeCurationSteps(startStep, endStep, isFreshRun, stepTaskOverride);
            return;
        }

        stopActiveRun();
        const controller = new AbortController();
        appState.abortController = controller;
        const pipeline = CURATION_PIPELINE;

        if (isFreshRun) {
            appState.isRealSession = true;
            appState.stepOutputs = {};
            appState.stepRelays = {};
            appState.pendingClarification = null;
        } else {
            appState.isRealSession = true;
        }

        setRunningUi(true, `准备执行第 ${startStep} 步`);

        try {
            for (let s = startStep; s <= endStep; s++) {
                if (controller.signal.aborted) break;
                const meta = pipeline[s - 1];
                appState.currentStep = s;
                appState.selectedStep = s;
                appState.selectedAgent = meta.agent;
                appState.nodeOverrides = {
                    _activeAgents: [meta.agent],
                    _bubbleTarget: meta.agent,
                    _bubble: meta.bubble,
                    _hubPill: meta.hubPill,
                    [meta.agent]: { status: 'active', pillText: meta.agentActivePill },
                };
                renderAll();

                const stepQuery = buildStepCurationQuery(meta, pipeline.length);
                const round = await runLiveRound({
                    query: stepQuery,
                    defaultAgent: meta.agent,
                    phaseLabel: `第 ${s}/${pipeline.length} 步 · ${meta.stepName}`,
                    signal: controller.signal,
                });

                const isErr = round.resultType === 'error';
                const isClar = round.resultType === 'clarification';

                appState.stepOutputs[s] = parseLiveDeliverable(meta, round.text, {
                    isError: isErr,
                    isClarification: isClar,
                    rawPartnerText: round.rawPartnerText,
                    trace: round.trace,
                    subtitle: isClar
                        ? `${meta.partnerDisplay} · 请补充信息`
                        : `${meta.partnerDisplay} · 耗时 ${round.trace.elapsedSec}s`,
                });

                if (isClar) {
                    appState.pendingClarification = {
                        sessionId: round.sessionId,
                        activeTaskId: round.activeTaskId,
                        targetStep: s,
                    };
                    syncScenarioTabsUi();
                    renderAll();
                    showToast('智能体请求补充信息，请在底部输入框直接回复', 4000);
                    els.composerInput.focus();
                    return;
                }

                if (!isErr) {
                    appState.stepRelays[s] = `### 第 ${s} 步 / 共 ${pipeline.length} 步\n${round.text}`;
                }
                appState.nodeOverrides = null;
                saveCurrentToHistory();
                renderAll();
            }

            if (!controller.signal.aborted) {
                showToast(
                    endStep > startStep
                        ? `已完成第 ${startStep}～${endStep} 步真实 ACPs 编排，可点击「方案视图」阅览全卷`
                        : `第 ${startStep} 步「${pipeline[startStep - 1].stepName}」真实产出已更新`,
                    3500
                );
            }
        } catch (err) {
            if (err.message !== 'ABORTED') {
                console.error('ACPs curation error:', err);
                showToast(`调用失败：${err.message}`, 4200);
            }
        } finally {
            appState.nodeOverrides = null;
            setRunningUi(false);
            renderAll();
        }
    }

    /**
     * 真实执行：推文创作
     * 第 1 步（隐式前置报告）：调用 /bridge/museum/hot-topic 真实产出《观众热点与选题洞察报告》
     * 第 2~4 步：把热点洞察结论传入 ACPs Leader（museum_hot_post），并行调度藏品管理 + 文创开发并生成公众号推文
     */
    async function executeRealHotPost(userQuery) {
        stopActiveRun();
        const controller = new AbortController();
        appState.abortController = controller;
        appState.isRealSession = true;
        appState.pendingClarification = null;
        appState.stepOutputs = {};
        appState.stepRelays = {};
        appState.currentStep = 1;
        appState.selectedStep = 1;
        appState.selectedAgent = 'operation';

        let hotTopicReportGenerated = false;
        let relayHint = '';

        try {
            // ── 第 1 步：隐式生成真实《观众热点与选题洞察报告》 ───────────────────
            if (appState.bridgeAvailable) {
                appState.nodeOverrides = {
                    _activeAgents: ['operation'],
                    _bubbleTarget: 'operation',
                    _bubble: '分析近期热点与目标受众偏好',
                    _hubPill: '开展热点洞察',
                    operation: { status: 'active', pillText: '撰写洞察报告' },
                    collection: { status: 'waiting', pillText: '等待热点结论' },
                    creative: { status: 'waiting', pillText: '等待热点结论' },
                    exhibition: { status: 'waiting', pillText: '等待汇总成稿' },
                };
                setRunningUi(true, '第 1/4 步 · 生成热点洞察报告');
                renderAll();

                try {
                    const htResp = await fetch('/bridge/museum/hot-topic', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ query: userQuery }),
                        signal: controller.signal,
                    });
                    const htData = await htResp.json().catch(() => ({}));
                    if (htResp.ok && htData.report && !htData.error) {
                        hotTopicReportGenerated = true;
                        relayHint = htData.relayBrief || '';
                        appState.stepOutputs[1] = {
                            title: '观众热点与选题洞察',
                            subtitle: `运营助手 · 实时洞察（耗时 ${htData.elapsedSec || 2}s）`,
                            isLiveResult: true,
                            isExplicitReport: true,
                            donePill: '洞察报告已成',
                            markdown: htData.report,
                            trace: {
                                sessionId: 'bridge_hot_topic',
                                partnerNames: '运营与观众宣传智能体（前置洞察）',
                                elapsedSec: htData.elapsedSec || 2,
                                scenario: 'museum_hot_post',
                            },
                        };
                        appState.currentStep = 2;
                        appState.selectedStep = 1;
                        appState.selectedAgent = 'operation';
                        renderAll();
                    }
                } catch (htErr) {
                    if (htErr.name === 'AbortError') throw new Error('ABORTED');
                    console.warn('Hot-topic pre-step skipped:', htErr);
                }
            }

            if (controller.signal.aborted) throw new Error('ABORTED');

            // ── 第 2~4 步：提交至 ACPs Leader 并行调度藏品管理 + 文创开发 ──────────
            const baseQuery = /(推文|公众号)/.test(userQuery)
                ? userQuery
                : `${userQuery}，请推荐馆藏文物和对应文创产品，生成一篇微信公众号推文草稿`;
            const query = relayHint ? `${baseQuery}（${relayHint}）` : baseQuery;

            appState.currentStep = 2;
            appState.nodeOverrides = {
                _activeAgents: ['collection', 'creative'],
                _bubbleTarget: 'creative',
                _bubble: '并行检索文物与匹配在售文创',
                _hubPill: '并行调度双智能体',
                operation: { status: 'done', pillText: hotTopicReportGenerated ? '洞察报告已成' : '热点已解析' },
                collection: { status: 'active', pillText: '检索馆藏文物' },
                creative: { status: 'active', pillText: '匹配在售文创' },
                exhibition: { status: 'waiting', pillText: '等待汇总成稿' },
            };
            setRunningUi(true, '第 2–3/4 步 · 并行调度藏品与文创');
            renderAll();

            const round = await runLiveRound({
                query,
                defaultAgent: 'creative',
                phaseLabel: '推文创作',
                signal: controller.signal,
                onUpdate: (leaderRes, partnerTasks) => {
                    // 仅在前置报告未生成时，用规划结果兜底填充第 1 步
                    const planning = leaderRes.activeTask?.planning;
                    if (!hotTopicReportGenerated && (planning?.selectedPartners || Object.keys(partnerTasks || {}).length > 0) && !appState.stepOutputs[1]) {
                        appState.stepOutputs[1] = buildUserFacingHotTopicInsight({
                            userQuery,
                            planning,
                            partnerTasks,
                        });
                        appState.currentStep = 2;
                        renderRightPanel();
                    }

                    // 一旦藏品管理或文创开发各自完成，立即把真实 Snapshot 写入对应步骤
                    Object.entries(partnerTasks || {}).forEach(([aic, pt]) => {
                        const key = mapPartnerToAgentKey(pt.partnerName || aic, pt.dimensions);
                        const st = String(pt.state || '').toLowerCase();
                        if (st === 'completed') {
                            const md = formatPartnerSnapshotAsMarkdown(key, pt);
                            if (key === 'collection' && md && !appState.stepOutputs[2]) {
                                appState.stepOutputs[2] = parseLiveDeliverable(HOTPOST_PIPELINE[1], md, {
                                    rawPartnerText: extractPartnerSnapshotText(pt),
                                    subtitle: `${pt.partnerName || '藏品管理智能体'} · 实时返回`,
                                });
                            }
                            if (key === 'creative' && md && !appState.stepOutputs[3]) {
                                appState.stepOutputs[3] = parseLiveDeliverable(HOTPOST_PIPELINE[2], md, {
                                    rawPartnerText: extractPartnerSnapshotText(pt),
                                    subtitle: `${pt.partnerName || '文创开发智能体'} · 实时返回`,
                                });
                            }
                        }
                    });
                },
            });

            // 补全各智能体节点成果：优先取 Partner Snapshot，若公开 API 未回传 snapshot 则自动从真实推文拆分对应章节 + 保留下发指令
            const artifactSection = extractMarkdownSection(round.text, /(文物|藏品|展品)/);
            const creativeSection = extractMarkdownSection(round.text, /(文创|周边|产品)/);
            const dispatchedBriefs = [];

            Object.entries(round.partnerTasks || {}).forEach(([aic, pt]) => {
                const key = mapPartnerToAgentKey(pt.partnerName || aic, pt.dimensions);
                const snapMd = formatPartnerSnapshotAsMarkdown(key, pt);
                const subText = pt.subQuery ? `【${pt.partnerName || aic}】\n${pt.subQuery}` : '';
                if (subText) dispatchedBriefs.push(subText);

                if (key === 'collection') {
                    const md = snapMd || artifactSection || `## 藏品管理智能体协作指令\n\n${pt.subQuery || '已完成馆藏文物检索。'}`;
                    appState.stepOutputs[2] = parseLiveDeliverable(HOTPOST_PIPELINE[1], md, {
                        rawPartnerText: subText || extractPartnerSnapshotText(pt),
                        trace: round.trace,
                        subtitle: `${pt.partnerName || '博物馆藏品管理智能体'} · 实时完成`,
                    });
                }
                if (key === 'creative') {
                    const md = snapMd || creativeSection || `## 文创开发智能体协作指令\n\n${pt.subQuery || '已完成在售文创匹配。'}`;
                    appState.stepOutputs[3] = parseLiveDeliverable(HOTPOST_PIPELINE[2], md, {
                        rawPartnerText: subText || extractPartnerSnapshotText(pt),
                        trace: round.trace,
                        subtitle: `${pt.partnerName || '博物馆文创开发智能体'} · 实时完成`,
                    });
                }
            });

            // 若第 1 步已产出真实洞察报告，保留报告正文，仅挂载协议追踪快照；否则用洞察提炼器兜底
            if (hotTopicReportGenerated && appState.stepOutputs[1]) {
                appState.stepOutputs[1].rawPartnerText = dispatchedBriefs.join('\n\n====================\n\n');
                appState.stepOutputs[1].trace = Object.assign({}, appState.stepOutputs[1].trace, {
                    sessionId: round.sessionId,
                    scenario: round.trace?.scenario || 'museum_hot_post',
                });
            } else {
                appState.stepOutputs[1] = buildUserFacingHotTopicInsight({
                    userQuery,
                    planning: round.leaderRes?.activeTask?.planning || null,
                    partnerTasks: round.partnerTasks,
                    articleMarkdown: round.text,
                    trace: round.trace,
                });
            }

            const isClar = round.resultType === 'clarification';
            const isErr = round.resultType === 'error';
            appState.stepOutputs[4] = parseLiveDeliverable(HOTPOST_PIPELINE[3], round.text, {
                isClarification: isClar,
                isError: isErr,
                rawPartnerText: round.rawPartnerText,
                trace: round.trace,
                subtitle: isClar ? '需要补充推文要求' : `运营助手整合 · 耗时 ${round.trace.elapsedSec}s`,
            });

            appState.currentStep = 4;
            appState.selectedStep = 4;
            appState.selectedAgent = 'exhibition';
            if (isClar) {
                appState.pendingClarification = {
                    sessionId: round.sessionId,
                    activeTaskId: round.activeTaskId,
                    targetStep: 4,
                };
                syncScenarioTabsUi();
            }
            saveCurrentToHistory();
            appState.nodeOverrides = null;
            renderAll();
            showToast(isClar ? '智能体请求补充信息' : '公众号推文已由 ACPs 双智能体协作生成！', 3400);
        } catch (err) {
            if (err.message !== 'ABORTED') {
                console.error('ACPs hot post error:', err);
                showToast(`推文生成失败：${err.message}`, 4200);
            }
        } finally {
            appState.nodeOverrides = null;
            setRunningUi(false);
            renderAll();
        }
    }

    /**
     * 真实执行：单轮直连 / 澄清续聊 / 补充细化
     */
    async function executeRealDirectOrFollowup(userText) {
        stopActiveRun();
        const controller = new AbortController();
        appState.abortController = controller;
        appState.isRealSession = true;

        const pipeline = getPipeline();
        const pending = appState.pendingClarification;
        const targetStep = pending ? pending.targetStep : Math.min(appState.selectedStep, pipeline.length);
        const meta = pipeline[targetStep - 1] || pipeline[0];

        setRunningUi(true, pending ? '继续处理澄清回复' : `ACPs 实时协作 · ${meta.stepName}`);
        appState.nodeOverrides = {
            _activeAgents: [meta.agent],
            _bubbleTarget: meta.agent,
            _bubble: userText.length > 18 ? `${userText.slice(0, 17)}…` : userText,
            _hubPill: '派发补充指令',
        };
        renderAll();

        try {
            const round = await runLiveRound({
                query: userText,
                sessionId: pending?.sessionId || null,
                activeTaskId: pending?.activeTaskId || null,
                defaultAgent: meta.agent,
                phaseLabel: pending ? '续聊处理' : meta.stepName,
                signal: controller.signal,
            });

            // 根据后端实际调度的 Partner 自动聚焦到对应节点
            const dispatchedKeys = Object.entries(round.partnerTasks || {}).map(([aic, pt]) =>
                mapPartnerToAgentKey(pt.partnerName || aic, pt.dimensions)
            );
            const focusAgent = dispatchedKeys[0] || meta.agent;
            const matchedStep = pipeline.find((p) => p.agent === focusAgent && p.step >= targetStep)
                || pipeline.find((p) => p.agent === focusAgent)
                || meta;

            const isClar = round.resultType === 'clarification';
            const isErr = round.resultType === 'error';

            appState.stepOutputs[matchedStep.step] = parseLiveDeliverable(matchedStep, round.text, {
                isClarification: isClar,
                isError: isErr,
                rawPartnerText: round.rawPartnerText,
                trace: round.trace,
                subtitle: isClar
                    ? '需要馆方补充信息'
                    : `${round.trace.partnerNames} · 耗时 ${round.trace.elapsedSec}s`,
            });
            if (!isErr && !isClar) {
                appState.stepRelays[matchedStep.step] = `### 第 ${matchedStep.step} 步\n${round.text}`;
            }

            appState.selectedStep = matchedStep.step;
            appState.selectedAgent = matchedStep.agent;
            appState.currentStep = Math.max(appState.currentStep, matchedStep.step);

            if (isClar) {
                appState.pendingClarification = {
                    sessionId: round.sessionId,
                    activeTaskId: round.activeTaskId,
                    targetStep: matchedStep.step,
                };
                showToast('智能体需要补充信息，请在下方直接回复', 3800);
            } else {
                appState.pendingClarification = null;
                showToast(`ACPs 实时协作已完成（耗时 ${round.trace.elapsedSec}s）`);
            }

            syncScenarioTabsUi();
            saveCurrentToHistory();
            appState.nodeOverrides = null;
            renderAll();
        } catch (err) {
            if (err.message !== 'ABORTED') {
                console.error('ACPs direct call error:', err);
                showToast(`后端调用失败：${err.message}`, 4200);
            }
        } finally {
            appState.nodeOverrides = null;
            setRunningUi(false);
            renderAll();
        }
    }

    /**
     * 统一提交入口：自动路由至真实 ACPs 后端或离线雅集演示
     */
    async function handleUserSubmission(rawText) {
        const text = String(rawText || '').trim();
        if (!text) return;

        // 0. 如果正在等待 run_museum_demo 补充目标观众人群
        if (appState.pendingAudienceNeed && shouldUseLiveBackend()) {
            const pendingAud = appState.pendingAudienceNeed;
            appState.pendingAudienceNeed = null;
            appState.requirement = `${pendingAud.need}（目标观众：${text}）`;
            syncScenarioTabsUi();
            await executeRealCurationSteps(pendingAud.startStep, pendingAud.endStep, pendingAud.isFreshRun);
            return;
        }

        // 1. 如果正在等待澄清回复，直接回传同一 sessionId
        if (appState.pendingClarification && shouldUseLiveBackend()) {
            await executeRealDirectOrFollowup(text);
            return;
        }

        // 2. 若在展览策划页输入了明显推文需求，自动切换至推文创作页签
        if (/(推文|公众号|文章草稿)/.test(text) && appState.scenario !== 'museum_hot_post') {
            switchScenario('museum_hot_post');
        }

        const isFreshBlankCuration = appState.scenario === 'museum_curation' && Object.keys(appState.stepOutputs).length === 0;
        const isNewExhibition = appState.scenario === 'museum_curation' && (
            isFreshBlankCuration
            || /(策划|办展|办一个|办一场|筹办|做一个|主题展|文化展|特展|新展|展览)/.test(text)
        );
        if (isNewExhibition || appState.scenario === 'museum_hot_post') {
            const newTitle = extractTitleFromQuery(text, appState.exhibitionTitle);
            appState.exhibitionTitle = newTitle;
            appState.sealChars = deriveSealChars(newTitle);
            appState.requirement = text;
        } else {
            appState.requirement = appState.requirement ? `${appState.requirement}；补充要求：${text}` : text;
        }

        if (shouldUseLiveBackend()) {
            if (appState.scenario === 'museum_hot_post') {
                await executeRealHotPost(text);
                return;
            }
            if (isNewExhibition && appState.flow === 'step8') {
                await executeRealCurationSteps(1, CURATION_PIPELINE.length, true);
                return;
            }
            // 在展览策划场景中，中途补充细化也优先通过桥接封装【单步编排指令】，防止 Partner 因职责边界拒单
            if (appState.scenario === 'museum_curation' && appState.bridgeAvailable) {
                const targetStep = Math.max(1, Math.min(appState.selectedStep, CURATION_PIPELINE.length));
                await executeRealCurationSteps(targetStep, targetStep, false, text);
                return;
            }
            await executeRealDirectOrFollowup(text);
            return;
        }

        // 离线或手动选择「雅集演示」模式
        await executeOfflineDemoAction(text);
    }

    async function executeOfflineDemoAction(userText) {
        stopActiveRun();
        const controller = new AbortController();
        appState.abortController = controller;
        const pipeline = getPipeline();
        const curStep = Math.min(appState.selectedStep, pipeline.length);
        const curMeta = pipeline[curStep - 1];
        setRunningUi(true, '演示推演中');

        try {
            appState.nodeOverrides = {
                _activeAgents: [curMeta.agent],
                _bubbleTarget: curMeta.agent,
                _bubble: userText.length > 16 ? `${userText.slice(0, 15)}…` : userText,
                [curMeta.agent]: { status: 'active', pillText: '响应补充要求' },
            };
            renderGraph();
            await new Promise((res) => setTimeout(res, 1100));
            if (controller.signal.aborted) return;

            const nextStep = appState.currentStep < pipeline.length ? appState.currentStep + 1 : 1;
            appState.currentStep = nextStep;
            appState.selectedStep = nextStep;
            appState.selectedAgent = pipeline[nextStep - 1].agent;
            appState.nodeOverrides = null;
            saveCurrentToHistory();
            renderAll();
            showToast(`离线演示已推进至第 ${nextStep} 步（启动本地 9031 后端后将自动走真实接口）`);
        } finally {
            setRunningUi(false);
        }
    }

    // =========================================================================
    // 事件绑定
    // =========================================================================
    function bindEvents() {
        els.tabCuration.addEventListener('click', () => switchScenario('museum_curation'));
        els.tabHotPost.addEventListener('click', () => switchScenario('museum_hot_post'));
        els.viewCollabBtn.addEventListener('click', () => switchView('collab'));
        els.viewPlanBtn.addEventListener('click', () => switchView('plan'));

        // 点击四个卫星节点：聚焦并检视其对应阶段成果
        SATELLITE_AGENTS.forEach((agent) => {
            const btn = document.getElementById(`btn-${agent}`);
            if (!btn) return;
            btn.addEventListener('click', () => {
                appState.selectedAgent = agent;
                const pipeline = getPipeline();
                const withOutput = pipeline.filter((p) => p.agent === agent && appState.stepOutputs[p.step]);
                const target = withOutput.length > 0
                    ? withOutput[withOutput.length - 1]
                    : pipeline.find((p) => p.agent === agent);
                if (target) appState.selectedStep = target.step;
                renderAll();
            });
        });

        const hubBtn = document.getElementById('btn-hub');
        if (hubBtn) {
            hubBtn.addEventListener('click', () => {
                const pipeline = getPipeline();
                const cur = pipeline[Math.min(appState.currentStep, pipeline.length) - 1];
                appState.selectedStep = cur.step;
                appState.selectedAgent = cur.agent;
                renderAll();
                showToast(`中枢「${appState.scenario === 'museum_hot_post' ? '运营助手' : '策展助手'}」· ${appState.backendOnline ? 'ACPs 后端在线' : '离线演示模式'}`);
            });
        }

        // 右侧步骤切换箭头
        els.prevStepBtn.addEventListener('click', () => {
            if (appState.selectedStep > 1) {
                appState.selectedStep -= 1;
                const meta = getPipeline()[appState.selectedStep - 1];
                if (meta) appState.selectedAgent = meta.agent;
                renderAll();
            }
        });
        els.nextStepBtn.addEventListener('click', () => {
            const pipeline = getPipeline();
            if (appState.selectedStep < pipeline.length) {
                appState.selectedStep += 1;
                const meta = pipeline[appState.selectedStep - 1];
                if (meta) appState.selectedAgent = meta.agent;
                renderAll();
            }
        });

        // 右侧主 CTA 按钮（查看详稿 / 真实执行本步）
        els.primaryCtaBtn.addEventListener('click', () => {
            if (els.primaryCtaBtn.dataset.mode === 'run-step') {
                if (shouldUseLiveBackend()) {
                    if (appState.scenario === 'museum_hot_post') {
                        executeRealHotPost(appState.requirement);
                    } else {
                        executeRealCurationSteps(appState.selectedStep, appState.selectedStep, false);
                    }
                } else {
                    appState.currentStep = appState.selectedStep;
                    renderAll();
                }
                return;
            }
            openDetailModal(appState.selectedStep);
        });

        els.expandResultBtn.addEventListener('click', () => openDetailModal(appState.selectedStep));

        els.copyResultBtn.addEventListener('click', () => {
            const data = appState.stepOutputs[appState.selectedStep];
            if (!data) {
                showToast('当前阶段暂无可复制内容');
                return;
            }
            copyToClipboard(data.markdown || `${data.title}\n${data.subtitle}`, `已复制「${data.title}」阶段成果`);
        });

        els.copyPlanBtn.addEventListener('click', () => {
            copyToClipboard(buildCombinedPlanMarkdown(), '已复制完整方案 Markdown');
        });

        els.exportPlanBtn.addEventListener('click', () => {
            const blob = new Blob([buildCombinedPlanMarkdown()], { type: 'text/markdown;charset=utf-8' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = `${appState.exhibitionTitle}_ACPs方案.md`;
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            URL.revokeObjectURL(url);
            showToast('已导出 Markdown 方案文件');
        });

        // 底部输入框提交 & 停止
        els.composerForm.addEventListener('submit', (e) => {
            e.preventDefault();
            if (appState.isRunning) {
                stopActiveRun();
                showToast('已停止当前 ACPs 协作任务');
                return;
            }
            const val = els.composerInput.value.trim();
            if (!val) {
                els.composerInput.focus();
                return;
            }
            els.composerInput.value = '';
            closeQuickMenu();
            handleUserSubmission(val);
        });

        // 快捷菜单 (+)
        els.quickMenuBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            const isHidden = els.quickMenu.classList.contains('hidden');
            els.quickMenu.classList.toggle('hidden', !isHidden);
            els.quickMenuBtn.classList.toggle('is-open', isHidden);
            els.quickMenuBtn.setAttribute('aria-expanded', String(isHidden));
        });

        els.quickMenu.querySelectorAll('.quick-item').forEach((btn) => {
            btn.addEventListener('click', () => {
                closeQuickMenu();
                const action = btn.dataset.action;
                const prompt = btn.dataset.prompt;
                if (action === 'advance-step') {
                    const pipeline = getPipeline();
                    const nextStep = Math.min(appState.currentStep + 1, pipeline.length);
                    if (shouldUseLiveBackend()) {
                        if (appState.scenario === 'museum_hot_post') {
                            executeRealHotPost(appState.requirement);
                        } else {
                            executeRealCurationSteps(nextStep, nextStep, false);
                        }
                    } else {
                        appState.currentStep = nextStep;
                        appState.selectedStep = nextStep;
                        appState.selectedAgent = pipeline[nextStep - 1].agent;
                        renderAll();
                    }
                } else if (action === 'run-full-demo') {
                    if (shouldUseLiveBackend()) {
                        if (appState.scenario === 'museum_hot_post') {
                            executeRealHotPost(appState.requirement);
                        } else {
                            executeRealCurationSteps(1, CURATION_PIPELINE.length, true);
                        }
                    } else {
                        showToast('未检测到本地 9031 后端，请先启动 local_stack.sh');
                    }
                } else if (prompt) {
                    els.composerInput.value = prompt;
                    els.composerInput.focus();
                }
            });
        });

        // 历史记录抽屉
        els.historyBtn.addEventListener('click', openHistoryDrawer);
        els.closeHistoryBtn.addEventListener('click', closeHistoryDrawer);
        els.historyBackdrop.addEventListener('click', closeHistoryDrawer);

        // 详情模态框
        els.closeModalBtn.addEventListener('click', closeDetailModal);
        els.detailModalBackdrop.addEventListener('click', (e) => {
            if (e.target === els.detailModalBackdrop) closeDetailModal();
        });
        els.modalCopyBtn.addEventListener('click', () => {
            const data = appState.stepOutputs[appState.selectedStep];
            copyToClipboard(data?.markdown || '', '已复制阶段详稿');
        });
        els.modalNextStepBtn.addEventListener('click', () => {
            const pipeline = getPipeline();
            if (appState.selectedStep < pipeline.length) {
                const nextStep = appState.selectedStep + 1;
                closeDetailModal();
                if (shouldUseLiveBackend() && appState.scenario === 'museum_curation' && !appState.stepOutputs[nextStep]?.isLiveResult) {
                    executeRealCurationSteps(nextStep, nextStep, false);
                } else {
                    appState.selectedStep = nextStep;
                    appState.selectedAgent = pipeline[nextStep - 1].agent;
                    renderAll();
                    openDetailModal(nextStep);
                }
            } else {
                closeDetailModal();
                switchView('plan');
            }
        });

        // 头像连接与设置浮层
        els.settingsBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            const open = els.settingsPopover.classList.contains('hidden');
            els.settingsPopover.classList.toggle('hidden', !open);
            els.settingsBtn.setAttribute('aria-expanded', String(open));
        });

        els.engineSelector.querySelectorAll('.seg-btn').forEach((btn) => {
            btn.addEventListener('click', () => {
                appState.engine = btn.dataset.engine;
                els.engineSelector.querySelectorAll('.seg-btn').forEach((b) => b.classList.toggle('is-active', b === btn));
                updateConnectionUi();
                renderGraph();
                showToast(`协作引擎已切换为：${btn.textContent}`);
            });
        });

        els.modeSelector.querySelectorAll('.seg-btn').forEach((btn) => {
            btn.addEventListener('click', () => {
                appState.mode = btn.dataset.mode;
                els.modeSelector.querySelectorAll('.seg-btn').forEach((b) => b.classList.toggle('is-active', b === btn));
                showToast(`通信模式：${btn.textContent}`);
            });
        });

        els.flowSelector.querySelectorAll('.seg-btn').forEach((btn) => {
            btn.addEventListener('click', () => {
                appState.flow = btn.dataset.flow;
                els.flowSelector.querySelectorAll('.seg-btn').forEach((b) => b.classList.toggle('is-active', b === btn));
                showToast(`编排节奏：${btn.textContent}`);
            });
        });

        els.recheckApiBtn.addEventListener('click', async () => {
            await probeBackend();
            showToast(appState.backendOnline ? '已连通 ACPs Leader 后端（http://localhost:9031）' : '未检测到本地 9031 后端');
        });

        els.newSessionBtn.addEventListener('click', () => {
            if (appState.isRealSession && Object.keys(appState.stepOutputs).length > 0) {
                saveCurrentToHistory();
            }
            stopActiveRun();
            const isHotPost = appState.scenario === 'museum_hot_post';
            appState.sessionId = `sess_${Date.now().toString(36)}`;
            appState.activeTaskId = null;
            appState.pendingClarification = null;
            appState.pendingAudienceNeed = null;
            appState.isRealSession = true;
            appState.exhibitionTitle = isHotPost ? '新推文选题' : '新展览策划';
            appState.sealChars = isHotPost ? ['雅', '集', '新', '篇'] : ['策', '展', '新', '篇'];
            appState.requirement = '';
            appState.stepOutputs = {};
            appState.stepRelays = {};
            appState.finalPlan = '';
            appState.currentStep = 1;
            appState.selectedStep = 1;
            appState.selectedAgent = getPipeline()[0].agent;
            appState.nodeOverrides = null;
            els.settingsPopover.classList.add('hidden');
            if (appState.view !== 'collab') {
                switchView('collab');
            }
            syncScenarioTabsUi();
            renderAll();
            els.composerInput.focus();
            showToast(isHotPost ? '已新建推文对话，请输入您的推文主题' : '已新建策展对话，请输入您的办展需求');
        });

        document.addEventListener('click', (e) => {
            if (!els.settingsPopover.classList.contains('hidden') && !els.settingsPopover.contains(e.target) && !els.settingsBtn.contains(e.target)) {
                els.settingsPopover.classList.add('hidden');
                els.settingsBtn.setAttribute('aria-expanded', 'false');
            }
            if (!els.quickMenu.classList.contains('hidden') && !els.quickMenu.contains(e.target) && !els.quickMenuBtn.contains(e.target)) {
                closeQuickMenu();
            }
        });

        document.addEventListener('keydown', (e) => {
            if (e.key === 'Escape') {
                closeDetailModal();
                closeHistoryDrawer();
                closeQuickMenu();
                els.settingsPopover.classList.add('hidden');
            }
        });
    }

    function closeQuickMenu() {
        els.quickMenu.classList.add('hidden');
        els.quickMenuBtn.classList.remove('is-open');
        els.quickMenuBtn.setAttribute('aria-expanded', 'false');
    }

    // =========================================================================
    // 启动初始化
    // =========================================================================
    async function bootstrap() {
        loadHistory();
        bindEvents();
        syncScenarioTabsUi();
        renderAll();
        await probeBackend();
    }

    bootstrap();
})();

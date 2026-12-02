// 功能一览（doc/design.md 2.36，1.8.2）：人工维护的一份，帮助页和引导最后一页共用。
// 每次发版写更新说明时，新功能在这里补一行（功能名 + 一句话 + 在哪 + 跳到哪）。不从更新说明自动生成：那边的标题是"这次改了什么"的写法。
// 1.8.4（2.40）：每行加"在哪"，"去看看"跳过去后按 point 指出控件（src/kit/spotlight.tsx）。
// point.id 是控件上的 data-feature；改界面时 data-feature 跟着控件走，单元测试检查每个 id 在界面代码里都有。
import type { PointSpec } from '../kit/spotlight';

export type FeatureTarget =
  | 'workbench'
  | 'gallery'
  | 'materials'
  | 'settings:appearance'
  | 'settings:storage'
  | 'settings:backup'
  | 'settings:novelai'
  | 'settings:ai'
  | 'settings:network'
  | 'settings:tags'
  | 'settings:agent'
  | 'settings:updates';
/** 帮助页里有演示动画的几个（用户 10-27：只挑常用、文字难懂、不好找的；src/settings/helpDemos.tsx） */
export type DemoId = 'drag' | 'compare' | 'inpaint' | 'pick' | 'random';
export interface Feature {
  name: string;
  text: string;
  /** 在哪：页面 · 位置 · 控件，只能从右键或快捷键进去的靠这一句说清楚 */
  where: string;
  go: FeatureTarget;
  point: PointSpec;
  demo?: DemoId;
}
// 工作台里要先有一张图的
const IMG = { id: 'open-image', text: '请先打开一张图片' };
export const FEATURES: { group: string; items: Feature[] }[] = [
  {
    group: '工作台',
    items: [
      {
        name: '读取提示词',
        text: '将 NovelAI 生成的图片拖入窗口、粘贴或打开，即可查看其提示词和参数',
        go: 'workbench',
        where: '工作台 · 将图片拖入窗口、按 Ctrl V 粘贴，或点击「打开图片」',
        point: {
          id: 'prompt',
          tip: '提示词和参数显示在此处',
          need: { id: 'open-image', text: '将图片拖入窗口，或点击此处' },
        },
      },
      {
        name: '按块整理',
        text: '提示词按块显示，Tag 带有分类颜色和中文译文；拖动可调整位置，右键可修改',
        go: 'workbench',
        where: '工作台 · 提示词栏',
        point: {
          id: 'blocks',
          before: 'tab-prompt',
          tip: '按块显示，拖动 Tag 可调整位置',
          need: IMG,
        },
        demo: 'drag',
      },
      {
        name: '复制提示词',
        text: '一键复制整段提示词，也可仅复制一块',
        go: 'workbench',
        where: '工作台 · 提示词栏右上角 · 复制',
        point: { id: 'copy', before: 'tab-prompt', need: IMG },
      },
      {
        name: '权重和括号',
        text: '点击 Tag 可修改译文、调整权重；花括号加强，方括号减弱',
        go: 'workbench',
        where: '工作台 · 点击 Tag',
        point: { id: 'tag', before: 'tab-prompt', tip: '点击 Tag 可修改译文、调整权重', need: IMG },
      },
      {
        name: '文本方式',
        text: '按 Ctrl E 切换为与 NovelAI 网页相同的文本编辑，再按一次切换回按块显示',
        go: 'workbench',
        where: '工作台 · 提示词右侧的「更多」 · 切换为文本编辑 · Ctrl E',
        point: {
          id: 'text-mode',
          before: 'tab-prompt',
          tip: '更多 → 切换为文本编辑，或按 Ctrl E',
          need: IMG,
        },
      },
      {
        name: '翻译和用中文写',
        text: '段落可翻译成中文，也可用中文书写后由 AI 改写为英文',
        go: 'workbench',
        where: '工作台 · 段落下方 · 翻译成中文 / 根据中文改写英文',
        point: { id: 'translate', before: 'tab-prompt', need: IMG },
      },
      {
        name: '角色',
        text: '每个角色的提示词各占一节，可添加角色、调整角色位置',
        go: 'workbench',
        where: '工作台 · 提示词栏 · 角色 · 添加角色',
        point: { id: 'characters', before: 'tab-prompt', need: IMG },
      },
      {
        name: 'V5 控制词',
        text: 'V5 的控制词显示中文名称，可通过节标题上的「V5 控制词」选择',
        go: 'workbench',
        where: '工作台 · 提示词标题右侧 · V5 控制词',
        point: { id: 'controls', before: 'tab-prompt', need: IMG },
      },
      {
        name: '参数和参考',
        text: '「参数」页签用于更换模型、调整步数和采样器；「参考」页签用于添加 Vibe、精确参考和底图',
        go: 'workbench',
        where: '工作台 · 提示词栏上方的「参数」「参考」页签',
        point: { id: 'tab-params', tip: '参数和参考位于这两个页签中', need: IMG },
      },
      {
        name: '版本和分支',
        text: '每次生成记为新版本，并注明修改内容；从旧版本生成会产生分支，可重命名和删除',
        go: 'workbench',
        where: '工作台 · 右侧的版本栏',
        point: { id: 'versions', need: IMG },
      },
      {
        name: '作为新作品打开',
        text: '修改较多时，可从一张图片另起一个作品，两者之间可互相跳转',
        go: 'workbench',
        where: '工作台 · 右键图片 · 作为新作品打开',
        point: { id: 'stage', tip: '右键图片 → 作为新作品打开', need: IMG },
      },
      {
        name: '新建空白作品',
        text: '点击标签栏最右侧的「+」，从空白提示词开始编写',
        go: 'workbench',
        where: '工作台 · 标签栏最右侧的 +',
        point: { id: 'new-blank' },
      },
    ],
  },
  {
    group: '生成和修图',
    items: [
      {
        name: '生成',
        text: '填写 NovelAI 持久令牌后即可生成，生成的图片自动保存到图片库',
        go: 'settings:novelai',
        where: '设置 · NovelAI 账号 · 持久令牌',
        point: { id: 'token' },
      },
      {
        name: '费用和免费范围',
        text: '「生成」旁始终显示消耗；超出免费范围时说明原因，并可一键改回',
        go: 'workbench',
        where: '工作台 · 右下角「生成」左侧',
        point: { id: 'cost', need: IMG },
      },
      {
        name: '生成队列',
        text: '生成过程中可继续添加，修改提示词后点击「加入队列」即添加一项任务；如需排好多项任务后统一生成，请右键「生成」并选择「仅加入队列」；在标题栏打开队列，可拖动调整顺序、修改张数、暂缓和暂停',
        go: 'workbench',
        where: '工作台 · 生成过程中点击右下角「加入队列」；点击标题栏右侧的生成状态',
        point: { id: 'cost', tip: '生成过程中此处变为「加入队列」', need: IMG },
      },
      {
        name: '挑图',
        text: '一版中图片较多时以网格显示，按空格保留、按 X 舍弃，挑选完成后一键将舍弃的图片移入回收站',
        go: 'workbench',
        where:
          '工作台 · 在版本栏中右键一版并选择「挑图…」，或在生成 10 张以上后点击通知中的「挑图」',
        point: { id: 'versions', tip: '右键一版 → 挑图…', need: IMG },
        demo: 'pick',
      },
      {
        name: '用量统计',
        text: '今天、本周、本月消耗的 Anlas 和生成张数，按操作和模型分类，并显示最近 30 天每天的用量',
        go: 'settings:novelai',
        where: '设置 · NovelAI 账号 · 用量',
        point: { id: 'usage' },
      },
      {
        name: '中转站',
        text: '可通过中转站生成，填写地址和 Key 后，测试连接会列出可用模型',
        go: 'settings:novelai',
        where: '设置 · NovelAI 账号 · 连接方式',
        point: { id: 'relay' },
      },
      {
        name: '放大、增强和变体',
        text: '图片下方的「放大」「增强」「变体」，浮层中预先显示结果尺寸和价格；变体以此图为底图一次生成多张相似的图',
        go: 'workbench',
        where: '工作台 · 图片下方的操作条 · 放大 / 增强 / 变体',
        point: { id: 'op-upscale', need: IMG },
      },
      {
        name: '图生图',
        text: '在「参考」页签中添加底图并调整强度和噪声，以此为基础生成',
        go: 'workbench',
        where: '工作台 · 「参考」页签 · 底图',
        point: { id: 'img2img', before: 'tab-refs', need: IMG },
      },
      {
        name: '局部重绘',
        text: '在大图上涂抹需要修改的区域，按免费尺寸重绘后自动贴回原位置',
        go: 'workbench',
        where: '工作台 · 图片下方的操作条 · 局部重绘',
        point: { id: 'inpaint', need: IMG },
        demo: 'inpaint',
      },
      {
        name: '扩图',
        text: '向四周扩大画布并绘制新增部分；可一次画完，也可按边分块，并预先显示尺寸和价格',
        go: 'workbench',
        where: '工作台 · 图片下方的操作条 · 扩图',
        point: { id: 'outpaint', need: IMG },
      },
      {
        name: '导演工具',
        text: '去背景、线稿、草图、上色、换表情、去杂物，结果记为新版本；去背景一次得到三张，并预先显示尺寸和价格',
        go: 'workbench',
        where: '工作台 · 图片下方的操作条 · 导演工具，或右键图片',
        point: { id: 'director', need: IMG },
      },
      {
        name: '两张图对比',
        text: '并排显示，或叠放后拖动分界线对比，下方列出两版提示词和参数的差异',
        go: 'workbench',
        where: '工作台 · 版本栏 · 右键缩略图并选择「与当前图片对比」，或按住 Ctrl 点击两张',
        point: { id: 'versions', tip: '右键缩略图 → 与当前图片对比', need: IMG },
        demo: 'compare',
      },
    ],
  },
  {
    group: '图片库',
    items: [
      {
        name: '导入图片和 ZIP',
        text: '拖入或点击「导入」，ZIP 中的图片可先挑选再导入，相同的图片仅保存一份',
        go: 'gallery',
        where: '图片库 · 右上角「导入」 · Ctrl I',
        point: { id: 'import' },
      },
      {
        name: '导入文件夹',
        text: '按其中的文件夹自动创建收藏集',
        go: 'gallery',
        where: '图片库 · 「导入」右侧的箭头 · 导入文件夹…',
        point: { id: 'import-folder', tip: '箭头 → 导入文件夹…' },
      },
      {
        name: '搜索和筛选',
        text: '按 Tag、模型、日期等条件查找图片',
        go: 'gallery',
        where: '图片库 · 上方的搜索框和「筛选」 · Ctrl K',
        point: { id: 'search' },
      },
      {
        name: '收藏集',
        text: '手动创建的收藏集，以及按条件自动收录的智能收藏集',
        go: 'gallery',
        where: '图片库 · 左侧栏 · 收藏集',
        point: { id: 'collections' },
      },
      {
        name: '合并方式',
        text: '同一作品的图片合并为一组显示，也可更换其他合并方式',
        go: 'gallery',
        where: '图片库 · 「视图」 · 分组',
        point: { id: 'view', tip: '视图 → 分组' },
      },
      {
        name: '大图',
        text: '按空格查看大图，滚轮缩放、拖动平移；透明图可切换棋盘格、白色、黑色背景',
        go: 'gallery',
        where: '图片库 · 选中一张后按空格',
        point: { id: 'card', tip: '选中一张后按空格查看大图' },
      },
      {
        name: '导出分享',
        text: '多选图片、一组或整个收藏集，导出为 ZIP 或文件夹；导出的是原图，包含提示词和参数',
        go: 'gallery',
        where: '图片库 · 多选后下方的「导出…」；右键收藏集 · 导出收藏集…',
        point: {
          id: 'export',
          need: { id: 'card', text: '按住 Ctrl 点击多张图片，下方操作条中有「导出…」' },
        },
      },
      {
        name: '回收站',
        text: '删除的图片先移入回收站，可以恢复；永久删除仅删除不再被使用的文件',
        go: 'gallery',
        where: '图片库 · 左侧栏底部',
        point: { id: 'trash' },
      },
      {
        name: '回收站自动清理',
        text: '打开后，移入回收站超过 30 天的图片将自动永久删除；默认关闭',
        go: 'settings:storage',
        where: '设置 · 图片库 · 自动清理回收站',
        point: { id: 'trash-clean' },
      },
      {
        name: '图片模糊',
        text: '仅模糊 NSFW 图片或模糊所有图片，可在标题栏一键切换；右键可选择「标为 NSFW」「不是 NSFW」',
        go: 'settings:appearance',
        where: '设置 · 通用 · 图片模糊；标题栏右侧的眼睛图标',
        point: { id: 'blur' },
      },
      {
        name: '素材',
        text: '常用块、角色和 Vibe 库，可随时插入提示词',
        go: 'materials',
        where: '素材 · 在左侧选择常用块、角色或 Vibe',
        point: { id: 'materials' },
      },
      {
        name: '随机池',
        text: '每行一条，用于存放画师串、动作或背景；在提示词中添加随机块后，每张图片生成前各抽取一次，抽取结果记录在图片上',
        go: 'materials',
        where: '素材 · 随机池；在工作台提示词的块之间点击「随机块」',
        point: { id: 'materials', tip: '在左侧选择「随机池」' },
        demo: 'random',
      },
      {
        name: '整套提示词',
        text: '将基础提示词、负面和所有角色一并保存，一键套用到当前作品；依次套用多套并加入队列，即可一次排好一组图',
        go: 'materials',
        where: '工作台 · 提示词栏顶部的「整套」；素材 · 整套',
        point: { id: 'materials', tip: '在左侧选择「整套」' },
      },
      {
        name: '素材回收站',
        text: '删除的常用块、角色、整套提示词、随机池和 Vibe 先移入回收站，可以恢复；不会自动清理，永久删除需要确认',
        go: 'materials',
        where: '素材 · 左侧栏底部',
        point: { id: 'materials', tip: '在左侧选择「回收站」' },
      },
    ],
  },
  {
    group: 'Agent 与设置',
    items: [
      {
        name: 'Agent',
        text: '安装技能后，Claude Code、Codex 等 Agent 可读取图片、整理图片库、添加生成任务',
        go: 'settings:agent',
        where: '设置 · Agent · Agent 技能',
        point: { id: 'agent' },
      },
      {
        name: '内置 AI',
        text: '用于起名、翻译、整理提示词，可使用 ChatGPT 账号登录或填写 API Key',
        go: 'settings:ai',
        where: '设置 · AI 服务 · 使用方式',
        point: { id: 'ai' },
      },
      {
        name: '翻译词典',
        text: '所有 Tag 的译文和分类，按使用次数排序，可直接修改',
        go: 'settings:tags',
        where: '设置 · 翻译词典',
        point: { id: 'dictionary' },
      },
      {
        name: '备份与恢复',
        text: '将图片库和设置导出为一个文件，更换电脑时导入',
        go: 'settings:backup',
        where: '设置 · 备份与恢复 · 导出',
        point: { id: 'backup' },
      },
      {
        name: '图片库位置',
        text: '图片库的保存位置和占用空间，可迁移到其他位置',
        go: 'settings:storage',
        where: '设置 · 图片库 · 图片存放位置',
        point: { id: 'storage' },
      },
      {
        name: '检查图片库',
        text: '图片显示不全、图片库打开缓慢或报错时，检查并重新整理图片库列表、缩略图和模糊预览',
        go: 'settings:storage',
        where: '设置 · 图片库 · 检查图片库',
        point: { id: 'library-check' },
      },
      {
        name: '网络和代理',
        text: '无法连接 NovelAI 时，可使用系统代理或手动填写代理',
        go: 'settings:network',
        where: '设置 · 网络 · 连接方式',
        point: { id: 'network' },
      },
      {
        name: '外观和关闭行为',
        text: '浅色、深色或跟随系统，动效，以及关闭窗口时退出或最小化到托盘',
        go: 'settings:appearance',
        where: '设置 · 通用',
        point: { id: 'appearance' },
      },
      {
        name: '检查更新',
        text: '发现新版本时可在本软件中下载和安装，并可查看每个版本的更新说明',
        go: 'settings:updates',
        where: '设置 · 关于与更新',
        point: { id: 'updates' },
      },
    ],
  },
];

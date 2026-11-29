// 完整引导（doc/design.md 2.36，1.8.2；最早 2.29、1.6.3）：新装第一次打开时一张卡片，按要做的事分 6 页，
// 最后一页"还有很多功能"打开帮助页的功能一览（引导自己不再列功能，清单只维护一份）。
// 每页上面一块用产品组件拼的示意（onboardArt.tsx），下面标题、两三条短说明和一个按钮。
// 不做高亮按钮一步步点的教程。随时跳过（Esc、点外面、"跳过"都算）；"设置·帮助"里可以重新查看。
// 自动验收按 data-onboard / data-onboard-page 找元素（任务 065），改名要同步。
import { useEffect, useRef, useState } from 'react';
import { Dialog } from '../kit/dialog';
import { useSwap } from '../kit/motion';
import { OnboardArt } from './onboardArt';

export type OnboardAction = 'recover' | 'tidy' | 'folder' | 'token' | 'fix' | 'agent' | 'help';
/** "重新查看引导"发这个窗口事件，App 收到后打开卡片 */
export const ONBOARDING_REPLAY = 'studio:onboarding-replay';
export const replayOnboarding = () => dispatchEvent(new Event(ONBOARDING_REPLAY));
const PAGES: {
  id: OnboardAction;
  title: string;
  points: string[];
  action: string;
}[] = [
  {
    id: 'recover',
    title: '拖入图片，恢复提示词',
    points: [
      'NovelAI 生成的图片中保存着提示词和参数，可拖入窗口、粘贴或打开',
      '提示词按块显示，Tag 带分类颜色和中文译文',
      '一键复制整段，也可仅复制一块',
    ],
    action: '打开图片',
  },
  {
    id: 'tidy',
    title: '整理提示词',
    points: [
      '点击 Tag 可修改译文、调整权重；拖动可调整位置',
      '修改的译文保存到翻译词典，之后相同的 Tag 均使用该译文',
      '按 Ctrl E 切换为文本方式，与 NovelAI 网页一样直接编辑文字',
    ],
    action: '打开翻译词典',
  },
  {
    id: 'folder',
    title: '将图片保存到图片库',
    points: [
      '导入文件夹时按其中的文件夹自动创建收藏集，相同的图片仅保存一份',
      '按 Tag、模型、日期搜索和筛选',
      '删除的图片先移入回收站，图片库也可整体导出备份',
    ],
    action: '导入文件夹',
  },
  {
    id: 'token',
    title: '填写令牌，直接生成',
    points: [
      '填写 NovelAI 持久令牌（也可使用中转站）后，修改提示词即可生成新的一版',
      '「生成」旁始终显示消耗，超出免费范围时说明原因',
      '每一版均注明修改内容，从旧版本生成会自动产生分支',
    ],
    action: '填写令牌',
  },
  {
    id: 'fix',
    title: '放大、增强和局部重绘',
    points: [
      '放大和增强位于图片下方，浮层中预先显示结果尺寸和价格',
      '局部重绘：在大图上涂抹需要修改的区域，按免费尺寸重绘后自动贴回',
      '修改后可与修改前并排对比，或叠放后拖动分界线对比',
    ],
    action: '前往工作台',
  },
  {
    id: 'agent',
    title: '交给 Agent 整理',
    points: [
      '安装技能后，Claude Code、Codex 等 Agent 可读取图片和提示词',
      '整理图片库、修改提示词、添加生成任务；需要付费的生成默认须由你确认',
    ],
    action: '设置 Agent',
  },
  {
    id: 'help',
    title: '更多功能',
    points: ['设置中的「帮助」页列出了所有功能，可搜索并直接跳转', '快捷键和本引导也可在此处查看'],
    action: '打开功能一览',
  },
];
const ART = {
  recover: 'recover',
  tidy: 'tidy',
  folder: 'folder',
  token: 'token',
  fix: 'fix',
  agent: 'agent',
  help: 'more',
} as const;

export function Onboarding({
  open,
  onClose,
  onAction,
}: {
  open: boolean;
  /** 看完、跳过都会调；由外面记成"看过" */
  onClose: () => void;
  /** 点了某一页的按钮：先关卡片，再去做这件事 */
  onAction: (action: OnboardAction) => void;
}) {
  const [at, setAt] = useState(0);
  const [dir, setDir] = useState(0);
  const go = (n: number) => {
    setDir(n > at ? 1 : -1);
    setAt(n);
  };
  const reset = useRef(0);
  const close = () => {
    onClose();
    // 卡片淡出以后再回到第一页，下次重新查看从头开始
    reset.current = window.setTimeout(() => {
      reset.current = 0;
      setAt(0);
      setDir(0);
    }, 300);
  };
  // 淡出还没完就又打开：直接回到第一页，不留着等会儿把翻到的页拨回去（080 汇报）
  useEffect(() => {
    if (!open || !reset.current) return;
    clearTimeout(reset.current);
    reset.current = 0;
    setAt(0);
    setDir(0);
  }, [open]);
  useEffect(() => () => clearTimeout(reset.current), []);
  const page = PAGES[at];
  const pages = useSwap(page, (p) => p.id);
  const last = at === PAGES.length - 1;
  return (
    <Dialog
      open={open}
      onClose={close}
      label="欢迎使用"
      className="onboard"
      initialFocus=".ob-next"
      data={{ 'data-onboard-page': page.id }}
    >
      <div className="ob">
        <div className="ob-swap swap">
          {pages.map(({ key, value, leaving }) => (
            <div
              key={key}
              className={`ob-page ${leaving ? 'leaving' : ''}`}
              data-enter={dir > 0 ? 'right' : dir < 0 ? 'left' : 'fade'}
              aria-hidden={leaving || undefined}
            >
              <OnboardArt id={ART[value.id]} />
              <h3>{value.title}</h3>
              <ul className="ob-points">
                {value.points.map((x) => (
                  <li key={x}>{x}</li>
                ))}
              </ul>
              <button
                className="btn"
                data-onboard={leaving ? undefined : 'action'}
                tabIndex={leaving ? -1 : undefined}
                onClick={() => {
                  close();
                  onAction(value.id);
                }}
              >
                {value.action}
              </button>
            </div>
          ))}
        </div>
        <div className="acts">
          <span className="ob-dots" aria-label={`第 ${at + 1} 页，共 ${PAGES.length} 页`}>
            {PAGES.map((p, i) => (
              <i key={p.id} className={i === at ? 'on' : ''} />
            ))}
          </span>
          <button className="btn quiet" data-onboard="skip" onClick={close}>
            跳过
          </button>
          {at > 0 && (
            <button className="btn" data-onboard="back" onClick={() => go(at - 1)}>
              上一页
            </button>
          )}
          {last ? (
            <button className="btn ink ob-next" data-onboard="done" onClick={close}>
              开始使用
            </button>
          ) : (
            <button className="btn ink ob-next" data-onboard="next" onClick={() => go(at + 1)}>
              下一页
            </button>
          )}
        </div>
      </div>
    </Dialog>
  );
}

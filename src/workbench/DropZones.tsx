// 向已打开标签页的工作台拖图时的分区遮罩（doc/design.md 2.14「拖入图片」）：
// 左边大块新建作品（默认），右边一列用于当前作品；指针在哪块哪块高亮，松手即执行。
// 落点靠 data-drop-zone，由 installFileDrop 读出来交给拖放处理。
import { Icon } from '../kit/controls';
import { hasImageName } from '../lib/imageNaming.js';
import type { ImageProject } from '../shared/types';
import { useGeneration } from '../state/generation';
import { dropOptions, hoveredZone, type DragState } from './dropActions';

export function DropZones({
  state,
  project,
}: {
  state: DragState;
  project: ImageProject | null | undefined;
}) {
  const relay = useGeneration().settings.connection === 'relay';
  const count = state.fileCount || 0;
  const hot = hoveredZone(state);
  const options = dropOptions(project, relay, count);
  const name = project && hasImageName(project) ? project.name : '';
  return (
    <div className="wb-drop" data-drop-zone="new" data-enter="fade">
      <div className={`wbd-zone wbd-new ${hot === 'new' ? 'on' : ''}`} data-drop-zone="new">
        <Icon name="add-box-line" />
        <b>新建作品</b>
        <small>{count > 1 ? `${count} 张图片，每张一个标签页` : '在新标签页中打开'}</small>
      </div>
      <div className="wbd-side">
        <span className="wbd-h">{name ? `用于「${name}」` : '用于当前作品'}</span>
        {options.map((o) => (
          <div
            key={o.zone}
            className={`wbd-zone ${hot === o.zone ? 'on' : ''} ${o.off ? 'off' : ''}`}
            data-drop-zone={o.zone}
            aria-disabled={!!o.off || undefined}
          >
            <Icon name={o.icon} />
            <span className="wbd-t">
              <b>{o.label}</b>
              {(o.off || o.hint) && <small>{o.off || o.hint}</small>}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

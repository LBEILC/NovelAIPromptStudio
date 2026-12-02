// 落点：指针下最近的 [data-drop-zone]（工作台拖图时分区选择动作，doc/design.md 2.14）
const zoneOf = (event) => event.target?.closest?.('[data-drop-zone]')?.dataset.dropZone || '';
// 拖动途中 files 是空的，张数只能从 items 数
const countOf = (event) =>
  Array.from(event.dataTransfer?.items || []).filter((item) => item.kind === 'file').length;

export function installFileDrop(element, { assess, onChange, onDrop }) {
  let depth = 0;
  const containsFiles = (event) => Array.from(event.dataTransfer?.types || []).includes('Files');
  const reset = () => {
    depth = 0;
    onChange({ active: false });
  };
  const preventNavigation = (event) => {
    if (containsFiles(event)) event.preventDefault();
  };
  const update = (event) => {
    if (!containsFiles(event)) return;
    event.preventDefault();
    onChange({
      active: true,
      ...assess(Array.from(event.dataTransfer.files || [])),
      zone: zoneOf(event),
      fileCount: countOf(event),
    });
  };
  const enter = (event) => {
    if (containsFiles(event)) {
      depth++;
      update(event);
    }
  };
  const leave = (event) => {
    if (containsFiles(event) && --depth <= 0) reset();
  };
  const drop = (event) => {
    if (!containsFiles(event)) return;
    event.preventDefault();
    const files = Array.from(event.dataTransfer.files || []);
    const zone = zoneOf(event);
    reset();
    if (files.length) onDrop(files, zone);
  };
  element.addEventListener('dragenter', enter);
  element.addEventListener('dragover', update);
  element.addEventListener('dragleave', leave);
  element.addEventListener('drop', drop);
  window.addEventListener('dragover', preventNavigation);
  window.addEventListener('drop', preventNavigation);
  window.addEventListener('dragend', reset);
  window.addEventListener('blur', reset);
  return () => {
    element.removeEventListener('dragenter', enter);
    element.removeEventListener('dragover', update);
    element.removeEventListener('dragleave', leave);
    element.removeEventListener('drop', drop);
    window.removeEventListener('dragover', preventNavigation);
    window.removeEventListener('drop', preventNavigation);
    window.removeEventListener('dragend', reset);
    window.removeEventListener('blur', reset);
  };
}

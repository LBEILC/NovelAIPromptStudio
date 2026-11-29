// 启动通知的「检查」：跳到设置 → 图片库并自动检查一次（app/state.tsx 发出，settings/libraryCheck.tsx 接住）
export const LIBRARY_CHECK_REQUEST = 'nps.library-check';
let pending = false;
export function requestLibraryCheck() {
  pending = true;
  dispatchEvent(new Event(LIBRARY_CHECK_REQUEST));
}
/** 有没有待处理的请求；读一次就清掉 */
export function takeLibraryCheckRequest() {
  const was = pending;
  pending = false;
  return was;
}

import { it, expect } from 'vitest';
import { trashNotice } from './trashNotice';

const v = (number: number, lastOfBranch = false) => ({
  workName: '雨后微光',
  number,
  branchName: '分支 2',
  lastOfBranch,
});
it('mentions versions that leave together with their last image', () => {
  expect(trashNotice('已移入回收站')).toBe('已移入回收站');
  expect(trashNotice('已移入回收站', [v(3)])).toBe('已移入回收站，第 3 版已没有图片，一并移除');
  expect(trashNotice('已移入回收站', [v(3, true)])).toBe(
    '已移入回收站，分支 2 仅剩这一版，一并移除',
  );
  expect(trashNotice('已移入回收站', [v(3)], true)).toBe(
    '已移入回收站，「雨后微光」第 3 版已没有图片，一并移除',
  );
  expect(trashNotice('已将 3 张移入回收站', [v(3), v(4)])).toBe(
    '已将 3 张移入回收站，2 个没有图片的版本一并移除',
  );
});

it('mentions works whose original went to the recycle bin', () => {
  expect(trashNotice('已移入回收站', [], true, ['雨后微光'])).toBe(
    '已移入回收站，其中包含「雨后微光」的原图，该作品将从起点继续',
  );
  expect(trashNotice('已将 3 张移入回收站', [], true, ['a', 'b'])).toBe(
    '已将 3 张移入回收站，其中包含 2 个作品的原图，这些作品将从起点继续',
  );
});

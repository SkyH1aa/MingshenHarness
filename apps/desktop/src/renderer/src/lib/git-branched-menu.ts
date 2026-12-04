// Path geometry adapted from NxUI BranchedMenu at cdcade414e86e6ce71783f9fda19d31410570cbb.
// NxUI MIT, with upstream React Bits attribution; see THIRD_PARTY_NOTICES.md.
export const GIT_REFERENCE_PAGE_SIZE = 40;
export const GIT_REFERENCE_ROW_HEIGHT = 36;
const PAD = 6;
const TRUNK = 14;
const RADIUS = 10;
const END = 32;

export function gitReferencePaths(index: number) {
  const y = PAD + index * GIT_REFERENCE_ROW_HEIGHT + GIT_REFERENCE_ROW_HEIGHT / 2;
  return {
    branch: `M ${TRUNK} ${y - RADIUS} A ${RADIUS} ${RADIUS} 0 0 0 ${TRUNK + RADIUS} ${y} H ${END}`,
    reach: `M ${TRUNK} 0 V ${y - RADIUS} A ${RADIUS} ${RADIUS} 0 0 0 ${TRUNK + RADIUS} ${y} H ${END}`,
  };
}

export function gitReferencePage(branches: readonly string[], query: string, page: number) {
  const needle = query.trim().toLocaleLowerCase();
  const filtered = needle
    ? branches.filter((branch) => branch.toLocaleLowerCase().includes(needle))
    : branches;
  const pages = Math.max(1, Math.ceil(filtered.length / GIT_REFERENCE_PAGE_SIZE));
  const index = Math.max(0, Math.min(pages - 1, Math.floor(page) || 0));
  const offset = index * GIT_REFERENCE_PAGE_SIZE;
  return {
    rows: filtered.slice(offset, offset + GIT_REFERENCE_PAGE_SIZE),
    total: filtered.length,
    page: index,
    pages,
    offset,
  };
}

-- Prerequisites: migrations/0001_init.sql and migrations/0003_zip_updates.sql.
-- Run manually in the Supabase SQL Editor as the project owner.
-- Fill v_download_url with the public HTTPS ZIP direct link before execution.
-- An empty URL deliberately aborts the transaction; no release is published.
-- Metadata must match the newly rebuilt continuous-scrolling and plan-layout package.
-- Rebuilding or replacing the ZIP requires recalculating its byte size and SHA-256.
-- ON CONFLICT replaces and reactivates the existing 1.3.8 release, if present.
-- Clients already on 1.3.8 need the rebuilt installer manually; same-version updates are not automatic.

begin;

do $release$
declare
  v_download_url text := '';
begin
  v_download_url := btrim(v_download_url);
  if v_download_url = '' then
    raise exception '请先填写 v_download_url：1.3.8 更新 ZIP 的公开 HTTPS 下载直链。';
  end if;
  if v_download_url !~* '^https://[^[:space:]]+$'
     or char_length(v_download_url) > 2048 then
    raise exception '下载直链须为不含空白、最多 2048 字符的公开 HTTPS URL。';
  end if;

  insert into public.mingshen_app_releases (
    version,
    download_page_url,
    notes,
    published_at,
    is_active,
    package_format,
    package_sha256,
    package_size
  )
  values (
    '1.3.8',
    v_download_url,
    $notes$1.3.8 更新公告

- 主页左侧可从项目选择器切换，项目名和当前会话优先；右侧审查、文件、终端和任务按需切换，不再上下堆叠。差异读不到时标为不可用，而非零改动。
- Code/Work 可直接处理明确的小任务；精确引用已安装技能不再遍历整个目录。历史边界有效时只重放新增工具事件，改写历史会重新核查。
- 优化长会话的有界历史读取和分段摘要；重启核对有效 CTX 快照，防止旧状态覆盖新显示。导入长历史按模型窗口 85% 总预算选择近期摘要，未纳入历史仍留在本地；摘要有损且可能收费。
- 修改前快照和 Git 基线延后至首次获准的潜在修改；纯只读且无可写扩展发现或 Hook 时不预先复制目录。快照或变更统计不完整会明确提示，不能保证整目录回滚。
- 快照按工作文件夹跨会话管理，支持查看、恢复和手动删除；默认永久保留，可设 1 至 3650 天后台清理。删除会话保留快照，宿主追踪的活动或未决恢复目录不清理、不恢复；恢复前须另行关闭内嵌终端及外部写入程序。
- 修复写入前补丁匹配、文件版本和其他前置校验失败误触进程恢复；多文件补丁保留已完成部分，不整体重放。Hook 遇不确定结果停止后续动作，真实未决副作用继续核实。
- 父 Agent 可在子任务运行时继续独立工作、查询、补充指导并收集结果。普通等待默认最多 30 秒，同批后续有工具时默认立即查询；超时不取消子任务。并发可设 0 至 8，默认 3；0 禁用子任务但保留历史。
- 长对话上下滚动自动衔接历史，无需点击翻页；保留问题跳转和超大消息分段查看。修复任务计划长执行者标识挤压标题，步骤、依赖和操作在窄栏仍可读。
- 支持十二类 Agent/Bridge 模型及八类 Agent 部分历史导入、10 GiB 逻辑预算与进度、同目录归组及项目显示名；保留来源格式、单条和附件限制。
- 完善 Images、Chat Completions、Responses 生图与白名单兼容；保留参考图、三并发、后台生成、提示词回导、划词侧聊、受控网页下载与 Magpie 插件说明。

升级前备份数据，schema 保持 11。原生文件通道仍受系统 PowerShell 策略限制，大数据操作可能耗时。已安装 1.3.8 需退出含托盘的旧进程后手动运行新安装器。$notes$,
    now(),
    true,
    'zip',
    '1e57fddf751c98f79a0c00207c88b9b06388380af5474227880dcacd6ea3d366',
    374907416
  )
  on conflict (version) do update
  set
    download_page_url = excluded.download_page_url,
    notes = excluded.notes,
    published_at = excluded.published_at,
    is_active = excluded.is_active,
    package_format = excluded.package_format,
    package_sha256 = excluded.package_sha256,
    package_size = excluded.package_size;
end;
$release$;

select
  version,
  download_page_url,
  notes,
  published_at,
  package_format,
  package_sha256,
  package_size
from public.mingshen_app_releases
where version = '1.3.8';

commit;

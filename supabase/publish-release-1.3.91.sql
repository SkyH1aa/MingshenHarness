-- Prerequisites: migrations/0001_init.sql and migrations/0003_zip_updates.sql.
-- Run manually in the Supabase SQL Editor as the project owner.
-- Fill v_download_url with a public HTTPS ZIP direct link without credentials.
-- An empty or malformed URL aborts before any release is written.
-- No assets have been uploaded, no release tag has been created, and no SQL has been executed.
-- The installed or packaged application was not started for verification.
-- Metadata belongs to the actual outer update ZIP, not the installer or connector ZIP.
-- Rebuilding or replacing the ZIP requires recalculating its byte size and SHA-256.
-- The upsert writes one row per version and refreshes its published_at timestamp.
-- It does not change schema, RLS, or RPC permissions.
-- URL shape checks here do not replace the updater's public-address and redirect checks.

begin;

do $release$
declare
  v_download_url text := '';
begin
  v_download_url := btrim(v_download_url);
  if v_download_url is null or v_download_url = '' then
    raise exception '请先填写 v_download_url：1.3.91 更新 ZIP 的公开 HTTPS 下载直链。';
  end if;
  if v_download_url !~* '^https://[^/@?#[:space:]]+([/?#][^[:space:]]*)?$'
     or char_length(v_download_url) > 2048 then
    raise exception '下载直链须为不含空白和用户凭据、最多 2048 字符的公开 HTTPS URL，且主机不能为空。';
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
    '1.3.91',
    v_download_url,
    $notes$1.3.91 发布说明

主程序与 Magpie 连接插件同步为 1.3.91。

- 新增 Token Dashboard：7 天、30 天与自选范围，查看近期/累计用量、峰值日期、面积图和立体堆叠图。
- 重整真实工作流：任务、计划、队列、思考、压缩检查点，以及命令、测试、错误栈、来源、工具和子 Agent 随事件显示并可折叠；支持链接预览。
- 工作区文件单击即可预览，覆盖代码、Markdown、本地 HTML、PDF、常见图片/音视频及 RTF；Office 文档提供结构化预览，非原版式渲染。
- 光轨采用日间朱红橙、夜间赛博霓虹配色，三种常驻动态背景、粒子、反射卡片、顶部 Dock、强度转轮与输入区特效。
- 简约空首页保持全屏小方块；已有内容的会话始终保留纯白/纯黑阅读区，左右动态方块渐隐衔接。恢复思考强度天平倾斜与交互，修复方块尺寸漂移。
- 修复消息叠加回滚与恢复重复问题；长会话和大仓库采用稳定分块、分页、有界缓存及 Worker 处理。
- 数据库沿用 schema 12，迁移前保留备份，连接插件继续同步有效上下文窗口。

更新前请备份本地数据并完全退出程序（含托盘）。$notes$,
    now(),
    true,
    'zip',
    '1e2a44c3e238f7ea2799cadb97c06f42f3ab75e8986db059e592267ffb98588d',
    377467843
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
where version = '1.3.91';

commit;

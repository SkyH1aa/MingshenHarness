-- Prerequisites: migrations/0001_init.sql and migrations/0003_zip_updates.sql.
-- Run manually in the Supabase SQL Editor as the project owner.
-- Fill v_download_url with a public HTTPS ZIP direct link without credentials.
-- An empty or malformed URL aborts before any release is written.
-- No assets have been uploaded, no release tag has been created, and no SQL has been executed.
-- Static package inspection is not an installation or upgrade test.
-- Metadata belongs to the actual outer update ZIP, not the installer or connector ZIP.
-- Verified on 2026-12-05: MingshenHarness-1.3.92-x64.zip, 377630100 bytes.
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
    raise exception '请先填写 v_download_url：1.3.92 更新 ZIP 的公开 HTTPS 下载直链。';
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
    '1.3.92',
    v_download_url,
    $notes$1.3.92 发布说明

主程序与 Magpie 连接插件同步为 1.3.92。

- 新增智能体团队：Code / Work 主会话可选用 1–8 个已有 Agent / SubAgent 配置，设置全队和成员规则，真实派发子任务后由主 Agent 汇总；保留普通子智能体。
- 首页新增任务调度面板，统一查看单 Agent、子任务与团队任务，提供任务收件箱、流程图、泳道等 11 个真实数据视图；支持搜索和筛选，刷新保留选择与展开状态，用时集中在相关图表和事件中。
- 新增两仪（纯白 / 纯黑）与魅紫（粉色 / 深暗荧光紫）纯色主题，无动态背景；空首页轮换 11 句标题与 6 种文字效果。
- 对话模型菜单和供应商设置支持供应商、模型名称与 ID 搜索，多关键词组合与键盘选择。
- Code / Work / Chat 可切换独立会话并行发送，草稿、附件、队列、审批与停止目标按会话隔离，不再因其他对话运行锁住入口。
- 自动完整工作区快照可在设置中关闭；空闲 Code / Work 对话可通过 /snapshot 或斜杠菜单手动创建，保留恢复及安全保护。
- 改善外部长历史导入续聊与有界压缩，原始记录不改不删；合并摘要采用主窗 15% 工作预算，提示词明确合计摘要不超过主窗 20% 的外层硬限，不将整个 CTX 误当摘要。
- 修正光轨日夜卡片与设置预览的旧配色覆盖；工作流成功状态保持同一行并压紧间距；修复生图空画布动效与图片拖尾被后台运行误停，签名支持重播。
- 简约空首页全幅小方块，含内容会话中央纯白 / 纯黑、两侧动效渐隐衔接；继续使用分页、有界加载、缓存与调度 Worker 降低长会话和大目录压力。
- 数据库沿用 schema 12；团队成员会发起独立模型请求，可能增加 Token 用量。

更新前请备份本地数据并完全退出程序（含托盘）。$notes$,
    now(),
    true,
    'zip',
    'de32c3b690f522a84d482d4d5570e80174c142375f097e75da46b0e8047defee',
    377630100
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
where version = '1.3.92';

commit;

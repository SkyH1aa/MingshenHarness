-- Prerequisites: migrations/0001_init.sql and migrations/0003_zip_updates.sql.
-- Run manually in the Supabase SQL Editor as the project owner.
-- Fill v_download_url with the public HTTPS ZIP direct link before execution.
-- An empty URL deliberately aborts before any release is written.
-- Metadata belongs to the newly built 1.3.81 startup-context-sync package.
-- Rebuilding or replacing the ZIP requires recalculating its byte size and SHA-256.
-- ON CONFLICT replaces and reactivates the existing 1.3.81 release, if present.

begin;

do $release$
declare
  v_download_url text := '';
begin
  v_download_url := btrim(v_download_url);
  if v_download_url = '' then
    raise exception '请先填写 v_download_url：1.3.81 更新 ZIP 的公开 HTTPS 下载直链。';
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
    '1.3.81',
    v_download_url,
    $notes$1.3.81 更新公告

- 首次导入后，在 Magpie 修改上下文窗口，等待其更新连接清单，完全退出含托盘的 Mingshen Harness 并重启，所有匹配的已有模型自动采用最新有效窗口，无需再次勾选导入。窗口可随时切换，不固定为200K；更具体的覆盖与小窗口模型以 Magpie 实际输出为准。
- 启动按网关、协议、鉴权和活动 Key 匹配，供应商改名仍可同步。保留模型ID、已有会话关联、名称、视觉、工具与思考能力；仅在最大输出超过新窗口时下调。不会新增或删除模型，也不进行后台轮询或模型调用。清单缺失、断开、损坏或策略拒绝时保留原值，异常进入诊断日志。
- 附带 Magpie 连接插件1.3.8_2，修复手动重导跳过已有模型窗口，支持网关 context_window 及同地址同Key的Agent专属窗口。首次或新增模型仍需主动扫描并选择导入。
- 更新 Magpie 安装、连接与排错文档，补充 README 的 QunaAPI 图文接入及赞助信息。保留1.3.8的长会话自由滚动、任务计划布局、多Agent协作、目录快照和生图兼容能力。

请同时升级主程序和连接插件；仅更新插件无法修复旧客户端。升级前备份本地数据，手动安装前完全退出旧进程。schema保持11，协议修订号和原子图标不变。安装器未签名，真实供应商及安装升级卸载仍需按现场环境验收。$notes$,
    now(),
    true,
    'zip',
    'b30172d9c9859a9d572a9ee46efb48817a2f00a5803e75f8a3e500bc59d3f429',
    374923689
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
where version = '1.3.81';

commit;

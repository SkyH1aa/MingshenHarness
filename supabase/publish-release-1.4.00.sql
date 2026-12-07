-- Prerequisites: migrations/0001_init.sql and migrations/0003_zip_updates.sql.
-- Run manually in the Supabase SQL Editor as the project owner, only after the matching
-- stable GitHub release and update ZIP have been uploaded and independently verified.
-- This row bridges 1.3.92 and earlier clients to 1.4.00. Newer clients read GitHub Releases.
-- Package metadata is for the outer update ZIP, not the installer or Magpie connector ZIP.
-- Verified locally on 2026-12-07: 377968349 bytes, SHA-256 below.
-- This script has not been executed against Supabase.

begin;

do $release$
declare
  v_download_url text := 'https://github.com/SkyH1aa/MingshenHarness/releases/download/v1.4.00/MingshenHarness-1.4.00-x64.zip';
  v_package_sha256 text := '5739e12488409b86be801ddfc21ff45de63dd07da998ffb2d79917fd487e3d91';
  v_package_size bigint := 377968349;
begin
  v_download_url := btrim(v_download_url);
  if v_download_url !~* '^https://[^/@?#[:space:]]+([/?#][^[:space:]]*)?$'
     or char_length(v_download_url) > 2048 then
    raise exception '下载直链须为不含空白和用户凭据、最多 2048 字符的公开 HTTPS URL，且主机不能为空。';
  end if;
  if v_download_url <> 'https://github.com/SkyH1aa/MingshenHarness/releases/download/v1.4.00/MingshenHarness-1.4.00-x64.zip' then
    raise exception '下载直链必须指向本版固定 GitHub Release ZIP 资产。';
  end if;
  if v_package_sha256 !~ '^[0-9a-f]{64}$' then
    raise exception '更新 ZIP SHA-256 必须为 64 位小写十六进制值。';
  end if;
  if v_package_size <= 0 or v_package_size > 2147483648 then
    raise exception '更新 ZIP 字节数必须在 1 到 2 GiB 范围内。';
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
    '1.4.00',
    v_download_url,
    $notes$1.4.00 正式版

1.4.00 起，新版本自动检查 GitHub Releases 最新稳定版；本 SQL 仅桥接 1.3.92 及更早客户端。

- 新增目标合同、可变目标、计划审批、验收证据与持久结算恢复。
- 新增智能体团队、任务调度面板、两仪／魅紫主题与供应商模型搜索。
- 修复带附件历史消息预览、编辑与重发，保留原附件且不暴露 Base64。
- 更新客户端前请备份本地数据，并完全退出程序（含托盘）。$notes$,
    now(),
    true,
    'zip',
    v_package_sha256,
    v_package_size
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
where version = '1.4.00';

commit;

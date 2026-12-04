# Supabase 初始化

## 1. 执行 SQL

在 Supabase SQL Editor 中按顺序手动执行：

1. `migrations/0001_init.sql`
2. `migrations/0002_optional_pg_cron.sql`，仅在项目允许 `pg_cron` 时执行
3. `migrations/0003_zip_updates.sql`，1.2.6 ZIP 更新必需，已部署项目可直接追加；不改旧 RPC 的返回字段

不要在客户端执行这些文件。

## 2. 发布新版本

只通过 SQL Editor、服务端任务或 Supabase Dashboard 写入发布记录。`anon` 角色不能直接写表。

**1.3.91 Windows x64 发布流程：** 本地交付不写入 Supabase。发布管理员取得公开下载地址后再执行以下步骤：

1. 从 `apps/desktop/release-artifacts` 取 `MingshenHarness-1.3.91-x64.zip`，核对实际字节数和 SHA-256 与同名 `.zip.json`、`.zip.sha256` 及 [publish-release-1.3.91.sql](publish-release-1.3.91.sql) 一致。安装 EXE 和独立的 Magpie 插件 ZIP 都不是更新包。
2. 上传该 ZIP，取得无需登录的公开 HTTPS 文件直链。重新下载核对后，将直链填在 SQL 的 `v_download_url`；留空会在写表前报错。不要填写分享网页或含凭据的地址。
3. 确认目标项目已部署 `0001` 和 `0003`，然后用 SQL Editor 执行脚本。`ON CONFLICT (version)` 会更新并重新激活已有的 `1.3.91` 记录。通过 `select * from public.mingshen_get_latest_release_v2();` 核对实际返回的版本、地址、大小和哈希。

有效发布记录生效后，旧版客户端可发现 1.3.91。首次安装请直接运行 Windows x64 安装器。此交付不包含上传、执行云端 SQL 或干净 Windows 安装测试。桌面验证与边界见[1.3.91 验证记录](../docs/VALIDATION_1.3.91.md)。

以下 1.3.81 说明为历史记录。[publish-release-1.3.81.sql](publish-release-1.3.81.sql) 使用当时正式 ZIP 元数据，执行前需填写直链；它不能用于发布 1.3.91。

历史包元数据取自 `apps/desktop/release-artifacts/MingshenHarness-1.3.81-x64.zip.json` 和同名 `.sha256`，该历史 ZIP 为374923689字节，SHA-256为 `b30172d9c9859a9d572a9ee46efb48817a2f00a5803e75f8a3e500bc59d3f429`；当时的独立核验见根目录 `AGENT.md` 第117节，不能用于1.3.91。该记录对应阶段未执行云端SQL。[1.3.8](publish-release-1.3.8.sql)、[1.3.7](publish-release-1.3.7.sql)及更早发布SQL仅保留历史；同版本旧包的SHA和大小也不能复用。执行前须确认已部署0001和0003。下方仍为结构示例，不能原样执行。`publish-release-1.3.3.sql`保留1.3.3历史发布元数据，`publish-release-1.3.2.sql`、`publish-release-1.3.1.sql`和`publish-release.sql`分别保留1.3.2/1.3.1/1.3.0历史元数据。历史过渡版1.2.6的 `publish-release-1.2.6.sql` 保留下载网页（`page`，哈希/大小为空）示例；不要将分享网页标记为ZIP直链。

```sql
insert into public.mingshen_app_releases (
  version,
  download_page_url,
  notes,
  published_at,
  is_active, package_format, package_sha256, package_size
)
values (
  '1.3.91',
  'REPLACE_WITH_PUBLIC_HTTPS_ZIP_URL',
  '修复 ...',
  now(),
  true, 'zip', 'REPLACE_WITH_64_CHARACTER_ZIP_SHA256', 1 -- replace hash and byte size
);
```

`version` 必须严格符合 `x.x.x`，每段 1 到 3 位数字。`download_page_url` 沿用旧字段名，但 ZIP 更新要求公开 HTTPS 直链。`package_format='zip'` 必须附 ZIP 的 SHA-256；`package_size` 是实际字节数。每次重新打包均须重新核对外层 ZIP，不能因版本号相同复用旧元数据。`package-win.cmd` 在生成 EXE 后自动生成 ZIP 及两个校验文件。

1.3.3 ZIP为318504814字节（303.75 MiB），SHA-256为`39039e54ec234f0c23ce629a6cb81aac5f26f979a264ff6f60f390f245d12d90`，对应`MingshenHarness-1.3.3-x64.zip`；下载地址已填为维护者提供的`SkyH1aa/MingshenHarness`仓库`V1.3.3` Release资产直链。ZIP根目录只有同版本安装EXE，解压长度319403978字节，其SHA-256与旁置EXE一致，安装器ProductVersion为1.3.3。该记录对应阶段未重新下载远端ZIP验证内容，只生成发布文件，没有执行云端SQL或上传包。旧版本SQL保留各自实际元数据，不混用。相同版本重新发布不会触发已安装同版本客户端的升级提示。

停用错误发布：

```sql
update public.mingshen_app_releases
set is_active = false
where version = '1.3.2'; -- replace with the exact incorrect release version
```

1.2.6 客户端优先通过 `public.mingshen_get_latest_release_v2()` 获取最新一条记录，404 时回退旧 RPC；旧客户端四字段接口保留，不允许直接查询表。

## 3. 客户端调用

更新检查：

```http
POST /rest/v1/rpc/mingshen_get_latest_release_v2
apikey: <publishable-key>
Content-Type: application/json

{}
```

正常返回数组，最多一条记录。

日志和崩溃报告分别调用：

- `public.mingshen_submit_telemetry(...)`
- `public.mingshen_submit_crash_report(...)`

两个 RPC 都要求客户端生成稳定的 `client_event_id` UUID。重复提交同一事件不会重复写入。

允许的 `metadata` 键：

- `error_family`
- `module`
- `os_build`
- `arch`
- `locale`
- `feature`
- `tool`
- `http_status`
- `duration_ms`

不得写入 prompt、回答、代码、命令、绝对路径、供应商 URL、API Key 或原始崩溃 dump。客户端即使提交这些字段，RPC 也会拒绝未知 metadata 键；`diagnostic_summary` 和 `redacted_stack` 仍必须由客户端先脱敏。

## 4. 保留期

诊断数据默认保留 30 天。

- 执行 `0002_optional_pg_cron.sql` 后，每天 03:17 自动清理。
- 不启用 `pg_cron` 时，可在后台任务或维护窗口调用 `public.mingshen_purge_expired_diagnostics()`。

## 5. 验证

使用 publishable key 调用两个 `mingshen_get_latest_release` / `mingshen_get_latest_release_v2` 应各返回最多一条；旧网页记录为 `page`，ZIP记录附哈希和大小。自动安装须用户确认，不绕过 Windows 安全提示；完整流程见 `docs/SUPABASE_DEPLOY.md`。

以下请求应失败或返回空权限错误：

```http
GET /rest/v1/mingshen_app_releases?select=*
apikey: <publishable-key>
```

`mingshen_telemetry_events` 和 `mingshen_crash_reports` 同样不能直接 SELECT。

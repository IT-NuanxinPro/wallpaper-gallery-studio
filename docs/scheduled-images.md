# 图片按批次预约发布

2026-12-12：已获授权提交并上线。Studio `8bf2787`、工作流 `e7e70f7`、网站 `8e7f723` 已推送；图床兼容补丁提交为 `26c3161`，仅使用临时脚本检出目录，未读取或修改大型本地图床。

生产 D1 已应用 `0002_scheduled_image_batches.sql`。Worker 版本为 `8643257f-26b5-48a2-90f0-c7a8104172b6`，保留原视频 Secrets 与资源绑定，图片开关已开启。工作流仓库同名开关和 Studio Pages 的 `VITE_IMAGE_SCHEDULE_ENABLED` 已开启。Studio 生产部署 `9f94ae17-90ab-4ef3-90e8-7e3d780dc0ec`、网站部署 Actions `48758823256` 均成功；网站 Pages ID 为 `9aaa4b5d-7515-4994-8be8-fc931fd11762`。

真实私有暂存验收：批次 `9c9bc169-6615-4285-b889-c1899cac59ad` 上传 295 字节 PNG，Actions `48926237910` 完成解码、SHA-256、160×90 尺寸和衍生图校验。可信回执、改期与取消均成功；最终为 `cancelled`，没有 `publishedAt` 或正式目录提交，图床 HEAD 保持 `26c3161`。私有测试素材按七天终态保留规则清理。正式内容发布仍需以用户下一批审核完成的图片验收，未把测试图片写入公开网站。

## 操作

图片上传页继续使用现有 AI 分析、分类和审核。选择“预约发布”会将当前待上传图片固定为一个批次，默认明天北京时间 09:00，也可指定未来日期和时间。同日已有预约时返回顺延后的实际排期。“图片排期”页面支持续传、补选原图、改期、取消和原批次重试。

即时上传不占预约日名额。每天最多一个预约批次；发布失败后本批及后续批次顺延。远期批次提前准备失败不会影响近期排期。到期发布优先于未来素材准备。

支持 JPEG、PNG、WebP，每批 1–100 张、每张 25 MiB；JSON 审核清单最多 1 MiB。图片完成云端解码与 SHA-256 校验才显示“已预约”，网站完成部署回执后显示“已上线”。未到期素材仅在私有暂存，不进入公开目录。

原文件保留在 IndexedDB 用于断线重传；云端核验或取消后释放。素材采集来源通过本地桥接重新获取可信云端回执，核对原文件哈希后沿用整批自动清理。仅有上传响应不能授权自动清理。

## 部署顺序

以下为后续增量部署顺序；本次结果见文首。

1. 保持三个功能开关关闭，确认即时图片、视频及手动全量同步没有正在执行的发布任务。
2. 在小型临时目录或远端 Git API 应用工作流仓库 `docs/scheduled-images/image-repository-compat.patch`。重新核对基准 SHA；不拉取本地图床。补丁保留批次字段、独立新增统计，并将每日 Bing 同步限定在 Bing 数据。
3. 部署 Gallery 的图片完整快照验证与 `publication_kind=image` 回执，旧视频输入保持兼容。
4. 发布工作流仓库的 `image-publish.yml` 和 `scripts/images/**`，保持仓库变量 `IMAGE_SCHEDULE_ENABLED=false`。图片预约与即时图片使用同一个 `process-wallpapers` 排队组。
5. 使用现有 Worker/D1/R2，应用 `worker/video/migrations/0002_scheduled_image_batches.sql`，部署 `wrangler.video.toml`。不创建新库/桶，不轮换视频内部密钥。先保留 Worker `IMAGE_SCHEDULE_ENABLED=false`。
6. 核对 Worker 仓库、分支、来源、内部密钥与工作流配置；核对私有桶已有 PUT/GET CORS。设置 Worker `IMAGE_SCHEDULE_ENABLED=true` 和工作流仓库同名变量为 true。
7. 构建工作台时设置 `VITE_IMAGE_SCHEDULE_ENABLED=true`。服务地址优先 `VITE_IMAGE_API_URL`，否则复用已配置的视频服务地址。本机采集桥接使用启动环境中的 `VITE_IMAGE_API_URL` 或 `VITE_VIDEO_API_URL`；修改环境后需重启本地工作台。
8. 用一批小图验证真实暂存、准备、改期、到期发布、网站和本地回执。准备十批应分配十个独立日期；禁止把测试批手工合并后冒充日更测试。

现有通用 `video-service-setup` 是首次视频基础设施配置工具，会管理视频消费者和服务密钥，本功能上线不应直接重跑该工具替代上述增量部署。

## 时间与恢复

`uploadedAt` 是上传批次创建时间；`scheduledAt` 是当前排期。首次提交正式 Git 目录前确定 `publishedAt`，成功后与 `metadataCommitSha` 一起冻结，公开 `createdAt` 使用该值。媒体上传失败后次日首次发布使用次日时间；Git 已成功但回报丢失时从已提交元数据恢复原值。网站确认完成时间单独记录为 `deployedAt`。

下载图、预览和缩略图沿用静态 Git/CDN 交付。每批固定 `v0.0.0-schedule-<batchId>` 资源标签，正式 Release 使用与即时图片、Bing 相同的递增数字版本和统计表。版本号在写发布统计前原子占用，冲突重新计算；发布记录保存当批总数与增量，旧批重试不重复计数、不抢占最新版本。已发布资源标签保持不变。R2 同步本批相关 JSON；旧批重试读取最新完整目录，不把后续批次覆盖回旧版。

准备中暂不开放改期/取消；已开始正式发布的批次只能重试，避免删除已公开的数据。成功或取消的私有素材七天后清理，待预约与失败素材保留。

## 验证

本轮结果：Studio 356 项通过；图片/视频 Worker 63 项通过；工作流图片 30 项、视频 36 项、静态兼容 15 项通过；Gallery 799 项通过、7 项既有权限集成测试跳过；本地采集 Python 45 项、图床补丁 8 项通过。两前端构建通过，修改文件静态检查与差异检查通过。构建保留现有大包/静态动态混用提示；生产私有暂存及部署结果见文首。

- Studio：`npm test`；Worker：`node --experimental-sqlite --test worker/image/tests/*.test.mjs worker/video/tests/*.test.mjs`。
- 本地采集：在 `server/local-collector` 运行 `WALLPAPER_COLLECTOR_TEST_DIR=<采集源码目录> python3 -m unittest test_bridge`，测试只操作临时素材。
- 工作流：`PYTHONPATH=scripts python3 -m unittest discover -s scripts/images/tests`，以及既有 video/metadata/timestamps 回归。
- Gallery：`pnpm test`，重点 `tests/deployment-snapshot.test.js`；构建与部署仍校验完整五系列快照。

覆盖部分上传、幂等恢复、并发抢占、跨午夜、失败顺延、旧批重试保留新批、大小写同时间排序、错误哈希/目录拒绝、视频兼容以及未配置服务不丢即时队列。

## 暂停与限制

暂停时关闭工作台入口及工作流消费者开关；正在运行的批次应先完成回报，再关闭 Worker 图片开关。保留 D1 任务与私有素材以便恢复，不回滚整个图床仓库，不修改视频开关。

定时器负责唤醒，数据库决定每日名额。排期是最早可发布时间，实际完成受 Actions 排队、媒体准备和网站部署耗时影响。

图床的手动 Gitee/全量同步仍是旧的独立仓库流程，跨仓库并发组不能互锁。启用本功能后，手动全量维护应先暂停预约消费者并等待在途批次结束，完成后再恢复；每日 Bing 已有单独隔离补丁。

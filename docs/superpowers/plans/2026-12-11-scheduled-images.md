# 图片批次预约发布实施计划

**目标：** 保留即时上传，新增私有暂存、每天一批、失败顺延的图片预约发布。

**架构：** 复用视频服务的 Worker、D1、私有 R2 与 GitHub 鉴权。预约图片使用独立数据表和 `scheduled-images/<batchId>/` 前缀；未到期不进入正式图床或公开 JSON。工作流按明确批次发布完整目录，部署完成后回报。

**范围：** 只实现图片预约；不读取或修改本地图床，不迁移历史资源，不调整视频业务。实现阶段不提交、推送或执行生产迁移。生产操作在代码和验证结果可审查后确认。

## 已确认规则

- 每个仓库按 Asia/Shanghai 每天最多发布一个预约批次；即时上传不占名额。
- 失败只重试原批次，其余未发布批次顺延，不自动合并补发。
- 默认明天 09:00，可选日期时间；同日冲突顺延到下一空闲日，返回实际排期。
- 一个批次 1–100 张 JPEG/PNG/WebP，每张沿用 25 MiB 上限；审核清单总计最多 1 MiB。AI 与人工审核在上传前完成。
- 上传部分失败保留同一批次，全部接收后才处理；云端完整解码并核验 SHA-256 后才能进入已预约。
- 准备完成后关闭页面不影响发布。API Key 不保存到服务端。
- `uploadedAt` 记录上传，`scheduledAt` 记录调整后的排期。首次正式 Git 目录提交确定 `publishedAt`，与提交 SHA 一起冻结，公开 `createdAt=publishedAt`；提交前跨日失败不提前固定时间，提交后重试从元数据恢复原时间。`deployedAt` 记录部署完成。
- 私有预约素材保留到成功发布或取消后的清理窗口，不套用视频素材的 30 天规则。

## 跨项目接口

所有公开接口使用现有 GitHub Bearer token，校验当前 Worker 配置仓库的写权限；客户端提交 repository={owner,repo,branch}，服务端拒绝错仓库。

`POST /image/batches`：{idempotencyKey, repository, scheduledAt?, files:[{id,name,size,sha256,contentType,series,category,subcategory,ai,localSource?}]}。
返回批次：{id,owner,repository,status,revision,uploadedAt,scheduledAt,publishedAt?,deployedAt?,files,result?,error?,metadataCommitSha?,deploymentRunId?}。
图片 ID 为客户端稳定 ID；服务端生成 sourceKey=`scheduled-images/<batchId>/<fileId>/source`。

- `GET /image/batches` → {batches}；仓库协作者共享排期。
- `GET /image/batches/:id` → batch。
- `POST /image/batches/:id/upload`，{fileIds:[id]} → {files:[{id,url,uploaded}]}，仅上传中可签 PUT。
- `POST /image/batches/:id/complete` → batch，校验全部对象大小后状态 queued。
- `PATCH /image/batches/:id/schedule`，{revision,scheduledAt} → batch。
- `POST /image/batches/:id/cancel`，{revision} → batch；未进入正式发布才允许取消。
- `POST /image/batches/:id/retry` → batch；同一批次、同一冻结清单。
- `GET /image/batches/:id/receipt` → {id,repository,verifiedAt,files}；仅准备校验完成后返回可信回执，供本地素材清理。

内部沿用 X-Video-Service-Token：

- `POST /internal/image/claim`，{runId} → {task,leaseToken,phase} 或 {task:null}；先准备 queued，再发布到期 scheduled；一天只领一批 publish。
- `POST /internal/image/batches/:id/heartbeat`，{leaseToken}。
- `POST /internal/image/batches/:id/objects`，{leaseToken} → {files:[{...file,sourceUrl,thumbnailUploadUrl,previewUploadUrl?,thumbnailUrl?,previewUrl?}]}；固定签名目录，无任意对象签名。
- `POST /internal/image/batches/:id/prepared`，{leaseToken,result:{files:[{id,format,resolution,thumbnail:{key,size,sha256},preview?:{key,size,sha256}}]}} → batch，验证完整结果与 R2 HEAD 后 scheduled。
- `POST /internal/image/batches/:id/progress`，{leaseToken,metadataCommitSha?,deploymentRunId?,status?}。
- `POST /internal/image/batches/:id/complete`，{leaseToken,metadataCommitSha,dataSha,deploymentId} → published。
- `POST /internal/image/batches/:id/fail`，{leaseToken,stage,message} → failed。

状态：uploading → queued → preparing → scheduled → publishing → deploying → published；失败保存阶段；cancelled 单独终态。
功能开关 `IMAGE_SCHEDULE_ENABLED` 与前端 `VITE_IMAGE_SCHEDULE_ENABLED` 默认关闭，复用视频服务 URL。
Worker 唤醒 `process-image-batches`；新工作流与即时图片共享 `concurrency.group=process-wallpapers`，每次按 task.id 处理。每 5 分钟补扫。
前端部署增加 `publication_kind=image`，旧值默认 video；run-name `image:<batchId>:<dataSha>`，回执 artifact `image-publication-result`。公开条目包含 batchId、batchSize，用于部署完整性核验。

## 实施任务

- [x] 云端批次：独立 migration、存储、公开/内部接口、调度、租约恢复、保留期；未到期、部分上传、同日争抢、跨日失败顺延、重复请求和视频兼容测试。
- [x] 工作流：Pillow 完整解码检查与预处理；指定批次原子提交媒体、JSON、时间戳和 stats；读取最新 HEAD 合并，冲突重算；独立资源标签、Release 及部署回执，不消费即时 pending。
- [x] 工作台：预约模式与排期页面，稳定幂等键、上传重试、改期/取消/发布失败重试；默认即时入口不变；既有深色弹层、胶囊反馈及局部滚动。
- [x] 网站：区分图片/视频发布回执，完整目录校验和批次完整性检查；保留旧视频部署接口；使用发布时生成的 createdAt。
- [x] 本地采集：新增云端暂存核验回执后清理路径，验证文件哈希；失败不清理，不把预约成功冒充上线成功。
- [x] 本地集成验收：10 批分配独立日期、同日只领1批、失败翌日顺延、未来数据不公开、已提交批次不重写、时间戳与历史字段保留、关闭页面恢复。
- [x] 获批生产上线：三项目提交推送、远端图床补丁、D1 migration、Worker/网站部署完成，功能开关已启用。
- [x] 真实私有批次验收：R2 上传、云端准备、可信回执、改期和取消通过；没有公开测试素材。记录见 `docs/scheduled-images.md`。
- [ ] 首批正式内容验收：等待用户审核后的真实图片批次，不将合成测试素材发布到网站。

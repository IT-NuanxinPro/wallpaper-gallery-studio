# AI 转发 Worker

`ai-proxy.js` 保留原 Cloudflare AI 代理入口，并为工作台提供 OpenAI 兼容接口的 HTTPS 转发。

线上工作台默认使用 `https://ai.061129.xyz/v1`，通过 Cloudflare Tunnel 访问 Sub2API，无需部署这个 Worker。

## 旧版 Worker 转发

旧版 Worker 路由地址：

```text
https://api.061129.xyz/v1
```

代理只开放：

- `GET /v1/models`
- `POST /v1/chat/completions`
- 对应路径的 `OPTIONS` 预检

Worker 通过同域名的 Cloudflare Tunnel 回源，依赖该域名的 DNS 和隧道路由。代理不替换或保存 Key，不修改模型和请求体。

域名仅给这两个路径配置 Worker Route，其他路径仍由原域名配置处理。旧 Cloudflare 代理根路径保存在 `legacy-cloudflare-proxy.js`，现有调用保持兼容。

## 部署与测试

```sh
node --test worker/tests/openai-relay.test.mjs
npx wrangler deploy --config wrangler.ai-proxy.toml
```

配置中的账号、域名与允许来源是本实例值。自行部署时修改 `wrangler.ai-proxy.toml` 和固定上游；不要建立接受任意 target/url 的开放代理。

## 边界

- Worker 使用 HTTPS 请求同域名的源站。
- 只允许配置中的工作台 Origin。命令行无 Origin 请求仍必须携带 Bearer Key。
- 成功 JSON 和 SSE 响应直接透传；不缓存、不读取完整流，客户端取消信号传给上游。
- Worker 用 manual 模式处理重定向，任何 3xx 拒绝，不把 Authorization 带到新目标。
- 不转发 Cookie/Origin 等无关请求头，不返回 Set-Cookie；日志观测默认关闭。
- 上游401/429等状态保留，Worker内部异常只返回固定提示。

# 站外免费合成拨测与 HTTPS 证书到期预警接入手册

> **为什么必须配站外拨测？**  
> 生产服务器 `jgzg-prod` 本机已配置 `jiangkong-healthcheck.timer`（每 5 分钟体检）和 `jiangkong-db-backup-monitor.timer`。但如果出现**整台云服务器宕机、机房断网、欠费停机或 Nginx/证书整体不可达**，本机脚本会随服务器一起“失声”，发不出告警邮件。  
> 站外免费拨测从公网独立节点每 5 分钟探测 `https://jgzg.site/api/health/readiness`，彻底消除单机监控盲区，**零额外服务器、零月费**。

---

## 一、探测目标与判定规则

| 配置项 | 推荐值 | 说明 |
| --- | --- | --- |
| 探测地址（URL） | `https://jgzg.site/api/health/readiness` | 同时覆盖 DNS、HTTPS 证书、Nginx 反代、NestJS API 与 PostgreSQL 连通性 |
| 请求方法 | `GET` | 只读健康接口，无认证、无副作用、低开销 |
| 探测频率 | **每 5 分钟** | 兼顾响应速度与免费额度 |
| 超时时间 | `10 秒` | 超过即记为一次失败 |
| 成功判定 | HTTP 状态码 `200` 且响应包含 `ready`（或 `ok`） | 防止返回 200 错误页被误判为正常 |
| 连续失败告警阈值 | **连续 2 次失败（约 5–10 分钟）** | 过滤单次公网抖动，避免半夜误报 |
| HTTPS 证书预警 | **到期前 14 天告警** | 即使本机 `certbot.timer` 续期异常，也能提前两周发现 |
| 恢复通知 | **开启** | 服务恢复在线后自动发送「已恢复」通知 |

---

## 二、方案 A：腾讯云云监控 · 免费站点拨测（优先推荐，国内节点最稳）

1. 登录 [腾讯云控制台](https://console.cloud.tencent.com/monitor/dialing) → **云监控 → 拨测管理 → 网站监控（免费版）**。
2. 点击 **新建监控任务**：
   - 任务名称：`建工智管生产可用性拨测`
   - 协议类型：`HTTPS`
   - 监控地址：`https://jgzg.site/api/health/readiness`
   - 探测周期：`5 分钟`
   - 探测点：勾选国内 2–3 个主流地区（如成都/广州/上海电信、联通）
3. **响应校验**：
   - 期望状态码：`200`
   - 响应体包含关键字：`ok` 或 `ready`（以当前 `/api/health/readiness` 实际返回字段为准）
4. **告警策略**：
   - 触发条件：可用率 `< 100%` 持续 2 个周期，或 **SSL 证书剩余有效期 `< 14 天`**。
   - 通知渠道：绑定所有者手机短信 / 邮件 / 微信通知（腾讯云免费额度完全覆盖偶发告警）。
5. 保存后等待 5 分钟，确认任务状态变为 **正常（绿色）**。

---

## 三、方案 B：UptimeRobot 免费版（备选 / 双保险）

1. 访问 [https://uptimerobot.com](https://uptimerobot.com) 注册免费账号（免费版支持 50 个监控项、5 分钟间隔）。
2. 点击 **Add New Monitor**：
   - Monitor Type：**Keyword**（关键字校验，比纯 HTTP 更可靠）
   - Friendly Name：`建工智管 jgzg.site`
   - URL：`https://jgzg.site/api/health/readiness`
   - Keyword：`ok`（或 `ready`）→ 选择 **Alert When Keyword Does NOT Exist**
   - Monitoring Interval：`5 minutes`
3. 在 **Alert Contacts** 添加所有者常用邮箱（如 QQ 邮箱，手机开启邮箱推送即可秒收提醒）。
4. 勾选 **SSL Certificate Monitoring**（如免费套餐不含证书天数告警，可同时保留方案 A 的腾讯云证书预警）。

---

## 四、演练与确认清单（配置完成后核验）

1. **正常态确认**：在公网浏览器或本地终端执行：
   ```bash
   curl -i https://jgzg.site/api/health/readiness
   ```
   确认返回 `HTTP/2 200` 且包含 `X-Request-Id` 响应头与就绪 JSON。
2. **告警通道演练**：在监控平台点击「发送测试通知」，确认所有者手机邮箱/短信能 1 分钟内收到提醒。
3. **单人值守联动**：收到站外告警时，按 [单人极简运维手册](./solo-maintenance.md#场景-a日常只读体检零风险) 授权 AI 只读排查 `jgzg-prod` 状态、证书与日志，切勿在未确认根因前盲目重启数据库。

# M4 账号安全、自愈体检与月度还原演练运维手册

> 适用范围：建工智管单人 + AI 极简安全维护模式（`jgzg-prod`）。  
> **安全红线**：本手册中的环境变量切换、`systemd timer` 启用均涉及生产服务器写入或重启，**必须先经业务所有者明确确认后执行**；在确认前全部开关保持向后兼容默认态。

---

## 一、账号与会话安全（免迁移上线）

### 1.1 在线设备管理与一键下线
- 入口：登录系统后进入 `/系统配置 → 账号与安全 → 登录设备与会话`。
- 能力：
  - 查看本人所有未过期活跃设备（设备/浏览器、IP、首次登录时间、最近活跃时间、当前设备标记）；
  - 单设备点击「下线」吊销指定会话；
  - 点击「下线其他所有设备」保留当前电脑/手机会话，立即吊销其余设备的刷新凭证，并记录审计日志（`auth.session.revoke` / `auth.session.revoke_others`）。

### 1.2 高权限岗位陌生设备短信二次验证（2FA）
- 适用岗位：`chairman`（董事长）、`general_manager`（总经理）、`finance_director`（财务总监）、`super_admin`（系统管理员）。
- 环境变量：
  - `AUTH_TOP_ROLE_2FA_ENABLED=true`（默认 `false`，待确认生产短信通道与 4 个高权限账号均绑定有效手机号后再开启）；
  - `AUTH_TRUSTED_DEVICE_SECRET=<至少32位随机串>`（未设置时安全回退至 `JWT_REFRESH_SECRET` 独立域前缀签名）；
  - `AUTH_2FA_CHALLENGE_SECRET=<至少32位随机串>`。
- 行为说明：
  - 高权限账号在新设备输入正确密码后，接口返回 `requiresTwoFactor: true` 并发送 6 位单次有效短信码（5 分钟有效、最多尝试 5 次、60 秒重发冷却、常量时间比对）；
  - 验证通过后自动签发 30 天 `HttpOnly; Secure; SameSite=Lax` 信任设备 Cookie（`jg_trusted_device`），常用办公电脑与手机 30 天内无需重复输验证码；
  - 修改密码或管理员重置密码提升 `sessionVersion` 后，历史信任设备自动失效。
- **秒级回滚**：将 `AUTH_TOP_ROLE_2FA_ENABLED` 改回 `false` 并重载 API 进程，立即恢复标准密码登录。

### 1.3 `HttpOnly` 刷新令牌与办公电脑空闲自动锁屏
- 后端已在登录、刷新、改密与修改资料响应中默认同步签发 `jg_refresh_token`（`HttpOnly; SameSite=Lax; Path=/api/auth`，HTTPS/生产自动加 `Secure`），同时兼容旧版 JSON body 请求。
- 如需彻底停止向前端 `localStorage` 下发明文 `refreshToken`，在所有者确认后开启：
  - `AUTH_COOKIE_REFRESH_ONLY=true`
- 前端空闲锁屏：
  - 默认 30 分钟无鼠标/键盘/触控操作（含电脑合盖休眠唤醒）自动弹出 TDesign 锁定弹窗，保留当前表单页面不丢失，输入当前密码（`POST /api/auth/verify-password`）原位解锁，或一键安全退出登录；
  - 可通过构建变量 `VITE_IDLE_LOCK_MINUTES` 调整（设为 `0` 关闭）。

---

## 二、老板专属 `/系统配置 → 系统健康` 体检卡

- 接口：`GET /api/system-health/overview`（严格限制 `chairman`、`general_manager`、`super_admin`，其余全部岗位返回 `403`）。
- 零 Shell 执行、零密钥暴露：只读汇总 API 进程内存/运行时长、PostgreSQL 连通性与延迟、迁移数量、`DutyNotificationOutbox` 待发/失败数、近 7 天高频下载与登录失败统计，以及可选的本机回执文件：
  - `SYSTEM_HEALTH_BACKUP_STATUS_FILE=/var/lib/jiangkong/status/backup-status.json`
  - `SYSTEM_HEALTH_RESTORE_DRILL_RECEIPT_FILE=/var/lib/jiangkong/status/monthly-restore-drill.json`

---

## 三、每月自动化 COS 恢复演练（`deploy/ops/monthly-cos-restore-drill.sh`）

### 3.1 本地干跑预检（零容器、零外网写入）
```bash
bash deploy/ops/monthly-cos-restore-drill.sh \
  --dry-run \
  --receipt-file /tmp/jg-drill-preview.json
```

### 3.2 生产 `systemd` 定时任务模板（经所有者确认后部署）

`/etc/systemd/system/jiangkong-monthly-cos-drill.service`：
```ini
[Unit]
Description=Jiangkong Monthly COS Backup Restore Drill
After=network-online.target docker.service

[Service]
Type=oneshot
WorkingDirectory=/srv/jiangkong/current
ExecStart=/usr/bin/bash /srv/jiangkong/current/deploy/ops/monthly-cos-restore-drill.sh \
  --backup-env /etc/jiangkong/db-backup.env \
  --cos-key db-backups/latest.dump \
  --sha256-file /var/lib/jiangkong/backups/latest.dump.sha256 \
  --receipt-file /var/lib/jiangkong/status/monthly-restore-drill.json
```

`/etc/systemd/system/jiangkong-monthly-cos-drill.timer`：
```ini
[Unit]
Description=Run Jiangkong Monthly COS Restore Drill on the 1st of each month

[Timer]
OnCalendar=*-*-01 04:00:00
Persistent=true

[Install]
WantedBy=timers.target
```

> 退场方式：`sudo systemctl disable --now jiangkong-monthly-cos-drill.timer` 即可立刻停用，零影响业务库。

---

## 四、每周只读对账哨兵与老板安全周报（`scripts/ops/weekly-consistency-and-boss-digest.mjs`）

### 4.1 干跑验证
```bash
node scripts/ops/weekly-consistency-and-boss-digest.mjs --dry-run
```

### 4.2 生产只读执行模板（每周一 09:00，须使用只读数据库账号）

`/etc/systemd/system/jiangkong-weekly-boss-digest.service`：
```ini
[Unit]
Description=Jiangkong Weekly Read-Only Consistency Watchdog & Boss Security Digest
After=network-online.target

[Service]
Type=oneshot
EnvironmentFile=/etc/jiangkong/watchdog-readonly.env
ExecStart=/usr/bin/node /srv/jiangkong/current/scripts/ops/weekly-consistency-and-boss-digest.mjs \
  --execute \
  --receipt-file /var/lib/jiangkong/status/weekly-digest.json
```

`/etc/systemd/system/jiangkong-weekly-boss-digest.timer`：
```ini
[Unit]
Description=Run Jiangkong Weekly Boss Digest every Monday 09:00

[Timer]
OnCalendar=Mon *-*-* 09:00:00
Persistent=true

[Install]
WantedBy=timers.target
```

---

## 五、对外《工程款对账单》

- 入口：已生效合同详情页顶部「生成《工程款对账单》」，支持设定对账基准日、页面干净打印及一键导出带动态溯源水印的正式 PDF（`GET /api/contracts/:contractKey/counterparty-statement` 与 `/pdf`）。
- 权限与口径：严格校验项目可见性与敏感财务读取权限，全部金额在服务端按分（BigInt）精确汇总并生成人民币大写，查阅与导出均写入审计日志。

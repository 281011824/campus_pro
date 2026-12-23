# 方案 B → 方案 A 一键切回指南

## 什么时候切回

项目稳定后，不再依赖本地 WireGuard/台式机，公网入口固定走云端时执行。

## 当前状态（方案 B · 2026-12-13）

```
外部客户端 → nginx:19003 → upstream campus_web
                              ├── 主：10.66.0.4:5004 ← 台式机权威主库
                              └── 备：127.0.0.1:5005 ← 云端镜像灾备
```

## 切回目标（方案 A · 稳定后）

```
外部客户端 → nginx:19003 → upstream campus_web
                              ├── 主：127.0.0.1:5005 ← 云端权威（稳定后）
                              └── 备：10.66.0.4:5004 ← 台式机灾备
```

## 切回步骤（复制粘贴即可）

在**云端服务器**上以 root 执行：

```bash
# 1) 备份当前 conf
cp -a /etc/nginx/conf.d/zz-campus.conf /etc/nginx/conf.d/zz-campus.conf.bak.$(date +%Y%m%d_%H%M%S)

# 2) 切回方案 A：主节点改回云端本地 5005，备节点改台式机 5004
sed -i 's/server 10.66.0.4:5004 max_fails=3 fail_timeout=10s;/server 127.0.0.1:5005 max_fails=3 fail_timeout=10s;/' /etc/nginx/conf.d/zz-campus.conf
sed -i 's/server 127.0.0.1:5005 backup;/server 10.66.0.4:5004 backup;/' /etc/nginx/conf.d/zz-campus.conf

# 3) 验证
grep -A 4 'upstream campus_web' /etc/nginx/conf.d/zz-campus.conf

# 4) 语法检查 + reload
nginx -t && nginx -s reload

# 5) 健康检查
curl -s -m 3 http://127.0.0.1:19003/api/v1/login -o /dev/null -w 'HTTP %{http_code}\n'
```

## 前提条件

切回方案 A 必须满足：
1. 云端 campus_pro DB 已是权威数据（不再依赖台式机同步）
2. db_sync.sh 同步方向反转（改为云端 → 台式机）
3. 所有写入路径已走云端

如果以上条件未满足，**不要切回**——此时切回会导致公网写入被台式机同步覆盖。

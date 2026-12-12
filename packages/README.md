# 安装包缓存

安装脚本使用版本清单中的 8 个必需包，游戏文件从本机 Steam 库复制。SteamCMD 为可选包。

安装包被 `.gitignore` 排除，不进入 Git 历史。要离线携带这些包，请复制整个 `packages` 文件夹；Git clone 后请运行：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\deploy\Get-Packages.ps1
```

只检查已有文件：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\deploy\Get-Packages.ps1 -VerifyOnly
```

版本、来源和 SHA256 以 `../packages.lock.json` 为准。哈希不一致时脚本会拒绝继续；不要通过删除校验来混用其他版本。安装包齐全仍不等于全流程离线：Steam 游戏本体、npm 依赖和尚未缓存的饰品图片需要另外准备。

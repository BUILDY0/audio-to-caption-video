# 开发与验证

## 规则

- 参数和默认值统一改src/schema.ts，前后端勿复制一份规则。
- ASR分段与时间原样保留；视觉字体/字号调整不改变Caption时间。
- CPU是基线，GPU保持可选；模型/上传/任务/输出不进Git。
- 任务草稿不静默覆盖；新输出文件不覆盖旧成片。
- Remotion包版本必须一致，package-lock.json随依赖变更提交。新机器优先npm ci，不使用npm audit fix --force批量升级。
- 公共字体保留OFL及manifest SHA256；不要提交非公开、无授权的图片/音频。

## 验证分层

1. npm run check：类型与单元回归，无需模型或GUI服务。
2. npm run build：前端生产构建；npm run doctor检查本地环境。
3. npm run build + npm run server：生产GUI3001；另开终端npm run smoke，自动获取官方公开语音样本、tiny.en、真实CPU三任务与完整解码。
4. 同一服务执行npm run test:e2e，验证GUI上传/草稿/校对/取消/失败重试/搜索/重渲染。脚本创建测试任务和产物，不删除个人文件。模型仍需先下载tiny.en。
5. GPU、长音频、多语言ASR准确率独立实测，不把单元模拟当成真实模型验收。

验收报告/截图写out/validation，保持本地不提交。docs/VALIDATION.md为本机历史记录，也不提交。

## 发布

查看git status和git diff；git add后执行npm run check:repository，再看git diff --cached --stat。禁止提交.env、私钥、token、.data、.workbuddy、音视频/SRT与模型权重。忽略目录不需要删除，禁止用清理命令删除个人或助手资料。

目标分支沿用远端master；正常git push，不force覆盖远端历史。Git身份只设置当前仓库，认证通过Git credential manager或已授权连接完成，密码/token不写项目配置。

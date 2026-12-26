# 项目开发约定（doc-tdd）

> 本文件由 doc-tdd skill 的 `init_project.sh` 生成；可按项目实际情况修改。

## 脚本入口

```bash
SKILL_DIR="${DOC_TDD_SKILL:-$HOME/.config/opencode/skills/doc-tdd}"
```

以下命令通过 `"$SKILL_DIR/scripts/..."` 调用 skill 脚本；设置环境变量 `DOC_TDD_SKILL` 可以覆盖默认安装目录。

## 目录

- 规格：`docs/specs/<slug>.md`
- 决策：`docs/adr/NNNN-<slug>.md`

## 测试

- 框架：`node --test`（Node 24）
- 命令：`npm run check`（`tsc --noEmit` + `node --test "test/core/*.test.ts" "test/architecture.test.ts"`）

## 规格语言

- 使用精确中文：明确主语与条件，量化阈值与范围，术语首次出现给定义。
- 每条 AC 必须能直接翻译成一个测试；禁止模糊词。
- 多层条件用「当…时，若…则…」或编号列表，不用「根据情况」省略。

## 标签规范

测试文件用注释标注来源：

```typescript
// @spec:<spec-id> @ac:<AC-x>
```

- `@spec:<id>` 必须对应 `docs/specs/<id>.md`
- `@ac:<AC-x>` 可选，用于把测试绑定到具体验收标准

## Git

- 分支：`<type>/<spec-id>`，一个分支只服务一个 spec
- 提交信息：`<type>(<scope>): <summary>` + `Spec:` / `AC:` trailer
- 生成：`python3 "$SKILL_DIR/scripts/commit_msg.py" --print ...`
- 校验：`python3 "$SKILL_DIR/scripts/commit_msg.py" --check <msg-file>`
- 可选 hook：`bash "$SKILL_DIR/scripts/install_git_hook.sh"`
- 历史即记忆：开工前运行 `bash "$SKILL_DIR/scripts/git_memory.sh" --spec <id>`

## 语言

按 `references/writing.md` 执行：主语明确、条件显式、量化、术语唯一；禁止用「尽量 / 适当 / 合理 / 等等」代替可判定条件。

## 提交前

1. 运行 `python3 "$SKILL_DIR/scripts/check.py" --git --language`
2. 按 `references/review.md` 自检
3. 确认 spec 的 AC 复选框、status、变更记录已更新

## 豁免

一次性脚本、纯样式调整、探索性 spike 可豁免，但必须在回复中说明原因与后续处理。

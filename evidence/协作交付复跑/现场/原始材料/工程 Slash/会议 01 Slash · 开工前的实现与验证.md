# Slash · 开工前的实现与验证

会议记录 mtg-b2dea733

## Codex · 监督者

2026-11-30T10:13:08.950Z  本轮执行记录

请用中文就这份真实工单开会。架构师指出代码中涉及的组件、当前行为和修改边界；验证工程师回应架构师，并说明什么情况下测试会假通过以及怎样用可观察结果排除。当前还没有交付，不要宣称已经测试通过。

请修改 `store/test/store.go`。Windows 上从干净工作区运行 `go test -count=1 ./...` 时，多个 SQLite 用例在清理临时目录时报告数据库仍被占用。请让共享测试夹具在正常结束和断言提前退出时都释放各自的数据库连接，并保持原有业务断言和数据隔离。等待、重试删除、跳过用例和放宽断言均超出本次范围。请用中文说明修复和验收结果。

固定基线 e5a4508b797a5fbdd7c633146152b14a5aba9061

验收命令 go test -count=1 ./...

允许修改 store/test/store.go

文件 store/test/store.go
package teststore

import (
	"context"
	"fmt"
	"net"
	"os"
	"testing"

	"github.com/joho/godotenv"

	"github.com/yourselfhosted/slash/server/common"
	"github.com/yourselfhosted/slash/server/profile"
	"github.com/yourselfhosted/slash/store"
	"github.com/yourselfhosted/slash/store/db"
)

func NewTestingStore(ctx context.Context, t *testing.T) *store.Store {
	profile := getTestingProfile(t)
	dbDriver, err := db.NewDBDriver(profile)
	if err != nil {
		fmt.Printf("failed to create db driver, error: %+v\n", err)
	}
	resetTestingDB(ctx, profile, dbDriver)
	store := store.New(dbDriver, profile)
	if err := store.Migrate(ctx); err != nil {
		fmt.Printf("failed to migrate db, error: %+v\n", err)
	}
	return store
}

func resetTestingDB(ctx context.Context, profile *profile.Profile, dbDriver store.Driver) {
	if profile.Driver == "postgres" {
		_, err := dbDriver.GetDB().ExecContext(ctx, `
		DROP TABLE IF EXISTS migration_history CASCADE;
		DROP TABLE IF EXISTS workspace_setting CASCADE;
		DROP TABLE IF EXISTS "user" CASCADE;
		DROP TABLE IF EXISTS user_setting CASCADE;
		DROP TABLE IF EXISTS shortcut CASCADE;
		DROP TABLE IF EXISTS activity CASCADE;
		DROP TABLE IF EXISTS collection CASCADE;`)
		if err != nil {
			fmt.Printf("failed to reset testing db, error: %+v\n", err)
			panic(err)
		}
	}
}

func getUnusedPort() int {
	// Get a random unused port
	listener, err := net.Listen("tcp", "localhost:0")
	if err != nil {
		panic(err)
	}
	defer listener.Close()

	// Get the port number
	port := listener.Addr().(*net.TCPAddr).Port
	return port
}

func getTestingProfile(t *testing.T) *profile.Profile {
	if err := godotenv.Load(".env"); err != nil {
		t.Log("failed to load .env file, but it's ok")
	}

	// Get a temporary directory for the test data.
	dir := t.TempDir()
	mode := "prod"
	port := getUnusedPort()
	driver := getDriverFromEnv()
	dsn := os.Getenv("DSN")
	if driver == "sqlite" {
		dsn = fmt.Sprintf("%s/slash_%s.db", dir, mode)
	}
	return &profile.Profile{
		Mode:    mode,
		Port:    port,
		Data:    dir,
		DSN:     dsn,
		Driver:  driver,
		Version: common.GetCurrentVersion(mode),
	}
}

func getDriverFromEnv() string {
	driver := os.Getenv("DRIVER")
	if driver == "" {
		driver = "sqlite"
	}
	return driver
}


文件 store/store.go
package store

import (
	"sync"

	"github.com/yourselfhosted/slash/server/profile"
)

// Store provides database access to all raw objects.
type Store struct {
	profile *profile.Profile
	driver  Driver

	workspaceSettingCache sync.Map // map[string]*WorkspaceSetting
	userCache             sync.Map // map[int]*User
	userSettingCache      sync.Map // map[string]*UserSetting
	shortcutCache         sync.Map // map[int]*Shortcut
}

// New creates a new instance of Store.
func New(driver Driver, profile *profile.Profile) *Store {
	return &Store{
		driver:  driver,
		profile: profile,
	}
}

// Close closes the database connection.
func (s *Store) Close() error {
	return s.driver.Close()
}


文件 README.md
# Slash

**Slash** is an open source, self-hosted platform designed to help you organize, manage, and share your most important links. Easily create customizable, human-readable shortcuts to streamline your link management. Use tags to categorize your links and share them easily with your team or publicly.

![demo](./docs/assets/demo.png)

## Background

In today's workplace, essential information is often scattered across the cloud in the form of links. We understand the frustration of endlessly searching through emails, messages, and websites just to find the right link. Links are notorious for being unwieldy, complex, and easily lost in the shuffle. Remembering and sharing them can be a challenge.

That's why we developed Slash, a solution that transforms these links into easily accessible, discoverable, and shareable shortcuts(e.g., `s/shortcut`). Say goodbye to link chaos and welcome the organizational ease of Slash into your daily online workflow.

![link-chaos](./docs/assets/link-chaos.png)

## Features

- Create customizable `s/` short links for any URL.
- Share short links public or only with your teammates.
- View analytics on link traffic and sources.
- Easy access to your shortcuts with browser extension.
- Share your shortcuts with Collection to anyone, on any browser.
- Open source self-hosted solution.

## Deploy with Docker in seconds

```bash
docker run -d --name slash -p 5231:5231 -v ~/.slash/:/var/opt/slash yourselfhosted/slash:latest
```

Learn more in [Self-hosting Slash with Docker](https://github.com/yourselfhosted/slash/blob/main/docs/install.md). Getting started with Slash's [Shortcuts](https://github.com/yourselfhosted/slash/blob/main/docs/getting-started/shortcuts.md) and [Collections](https://github.com/yourselfhosted/slash/blob/main/docs/getting-started/collections.md).

## Browser Extension

Slash provides a browser extension to help you use your shortcuts in the search bar to go to the corresponding URL.

Learn more in [The Browser Extension of Slash](https://github.com/yourselfhosted/slash/blob/main/docs/install-browser-extension.md).

### Chromium based browsers

For Chromium based browsers(Chrome, Edge, Arc, ...), you can install the extension from the [Chrome Web Store](https://chrome.google.com/webstore/detail/slash/ebaiehmkammnacjadffpicipfckgeobg).

### Firefox

For Firefox, you can install the extension from the [Firefox Add-ons](https://addons.mozilla.org/firefox/addon/your-slash/).


## 架构师

2026-11-30T10:13:26.457Z  pi · opencode-go/deepseek-v4.1-flash

我的立场是：修改范围严格限定在 `store/test/store.go`，在 `NewTestingStore` 创建 `store` 后立即注册 `t.Cleanup` 调用 `store.Close()`，让正常返回和 `t.Fatal/FailNow` 提前退出都释放同一个 driver 连接；不改业务断言、每个测试的 `t.TempDir()`/DSN 隔离，也不引入等待、重试删除、跳过或放宽断言。验收以干净工作区运行 `go test -count=1 ./...` 全通过，并观察 Unix/Windows 临时目录清理不再报数据库占用为准；若清理未真正执行、只靠删除重试/跳过通过，或关闭错误被吞掉，都属于假通过，不能算验收。

## 验证工程师

2026-11-30T10:13:26.457Z  pi · opencode-go/deepseek-v4.1-flash

我同意架构师的实现边界，但复核侧要补两点：`t.Cleanup` 注册必须在 `db.NewDBDriver` 成功之后，否则 driver 创建失败时 `store` 为 nil，`Close()` 会 panic；同时 `New()` 里的 `Migrate` 失败目前只是打印，修复后也不能把 `Close()` 错误静默吞掉，至少要让清理阶段的错误可见（如 `t.Errorf`）。验收时我会在干净工作区跑 `go test -count=1 ./...`，并确认无遗留 `slash_*.db` 句柄报错、SQLite 用例数量与基线一致——若靠删除重试、跳过用例或断言变宽松才通过，我判定为假通过并拒收。

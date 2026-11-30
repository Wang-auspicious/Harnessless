# Slash · 开工前的实现与验证

会议记录 mtg-ac21e4c1

## Codex · 监督者

2026-11-30T09:50:25.781Z  本轮执行记录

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

2026-11-30T09:50:51.511Z  pi · opencode-go/deepseek-v4.1-flash

我的实现边界严格限定在 `store/test/store.go`：在 `db.NewDBDriver` 成功后立即注册 `t.Cleanup` 关闭该 driver（若保留 `store.Close()` 则只注册一次，避免重复关闭），让正常返回和 `t.FailNow`/断言提前退出都走同一释放路径；不引入等待、重试删除、跳过用例、放宽断言，也不改 `store/store.go`。验收只认 Windows 干净工作区执行 `go test -count=1 ./...` 的完整结果：所有包真实运行、SQLite 用例未被跳过、无临时目录删除或数据库占用错误。假通过包括只跑部分包、用例被跳过、清理错误未使测试失败或只看退出码不看输出；可用 `-v`/逐包输出确认 SQLite 用例实际执行，并观察无 `TempDir RemoveAll cleanup` 报错来排除。

## 验证工程师

2026-11-30T09:50:51.511Z  pi · opencode-go/deepseek-v4.1-flash

我同意将修改严格限定在 `store/test/store.go`，但交付复核必须以 Windows 干净工作区实际执行 `go test -count=1 ./...` 的完整输出为准，不能只看退出码。验收时要确认 SQLite 用例真实执行且未被跳过、没有 `TempDir RemoveAll cleanup` 或数据库占用错误，并检查 `t.Cleanup` 只注册一次、先于临时目录清理执行且不会因 `store.Close()` 重复关闭。当前尚无交付，不能宣称测试通过。

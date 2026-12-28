.PHONY: help dev prod down restart status logs verify openapi e2e

help: ## Show available targets
	@grep -E '^[a-zA-Z0-9_-]+:.*?## .*$$' $(MAKEFILE_LIST) | awk 'BEGIN {FS = ":.*?## "}; {printf "  \033[36m%-12s\033[0m %s\n", $$1, $$2}'

dev: ## Start local API (:8000) and Web (:3000) in dev mode
	@./scripts/dev.sh up

prod: ## Start local API (:8000) and Web (:3000) using production Next.js build
	@./scripts/dev.sh up --prod

down: ## Stop local API and Web servers
	@./scripts/dev.sh down

restart: ## Restart local API and Web servers
	@./scripts/dev.sh restart

status: ## Check local API and Web server status
	@./scripts/dev.sh status

logs: ## Tail local API and Web logs (Ctrl+C exits without stopping servers)
	@./scripts/dev.sh logs

verify: ## Run full repo verification suite (Python, invariants, OpenAPI, Web)
	@./scripts/verify.sh

openapi: ## Regenerate OpenAPI schema and TypeScript types
	@./scripts/gen-openapi.sh

e2e: ## Run Playwright E2E tests against http://127.0.0.1:3000
	@cd apps/web && pnpm exec playwright test

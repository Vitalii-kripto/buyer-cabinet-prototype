# Buyer Cabinet Prototype

Стартовая инфраструктура тестового задания. Это не готовое решение; функциональные требования пока не получены.

## Local development

Node.js 24, npm.

```sh
npm ci
npm run dev
npm run lint
npm run typecheck
npm test
npm run build
npm run test:e2e
```

E2E использует установленный Google Chrome. Для публикации статического приложения используется каталог `dist/`. При необходимости серверной логики архитектура и хостинг будут уточнены по ТЗ.

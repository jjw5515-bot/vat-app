# 부가세 매출자료 정리 — 배포 가이드

## 사전 준비물
- GitHub 계정 (없으면 github.com에서 무료 가입)
- Vercel 계정 (없으면 vercel.com에서 GitHub로 로그인)
- Anthropic API 키 (console.anthropic.com에서 발급)

---

## STEP 1 — Node.js 설치 (처음 한 번만)

1. https://nodejs.org 접속
2. **LTS 버전** 다운로드 및 설치 (기본 설정으로 Next 누르기)
3. 설치 확인: 터미널(윈도우: PowerShell 또는 명령 프롬프트) 열고 아래 입력
   ```
   node -v
   ```
   버전 숫자가 나오면 성공

---

## STEP 2 — GitHub에 코드 올리기

1. github.com 로그인 → 우측 상단 + → **New repository**
2. Repository name: `vat-app` 입력 → **Create repository**
3. 이 폴더(vat-app) 전체를 GitHub Desktop 또는 아래 명령어로 업로드:

   ```bash
   cd vat-app 경로
   git init
   git add .
   git commit -m "first commit"
   git branch -M main
   git remote add origin https://github.com/[내계정]/vat-app.git
   git push -u origin main
   ```

   > GitHub Desktop을 쓰면 드래그 앤 드롭으로 가능 (https://desktop.github.com)

---

## STEP 3 — Vercel에 배포

1. vercel.com 접속 → GitHub 계정으로 로그인
2. **Add New Project** → GitHub에서 `vat-app` 선택 → **Import**
3. Framework Preset: **Next.js** 자동 감지됨
4. **Environment Variables** 섹션에서:
   - Name: `ANTHROPIC_API_KEY`
   - Value: `sk-ant-...` (Anthropic 콘솔에서 복사한 API 키)
5. **Deploy** 클릭

배포 완료되면 `https://vat-app-xxx.vercel.app` 같은 주소가 생깁니다.

---

## STEP 4 — 로컬에서 테스트 (선택사항)

```bash
# vat-app 폴더에서
npm install
```

프로젝트 루트에 `.env.local` 파일 만들고:
```
ANTHROPIC_API_KEY=sk-ant-여기에API키
```

```bash
npm run dev
```

브라우저에서 http://localhost:3000 접속

---

## 파일 구조

```
vat-app/
├── pages/
│   ├── index.js          ← 메인 UI
│   └── api/
│       └── claude.js     ← API 프록시 (API 키는 여기서만 사용)
├── package.json
└── README.md
```

---

## 보안 주의사항

- API 키는 절대 index.js나 프론트엔드 코드에 넣지 마세요
- Vercel 환경변수에만 저장하면 외부에 노출되지 않습니다
- `.env.local` 파일은 git에 올리지 마세요 (.gitignore에 자동 포함됨)

---

## 비용

- Vercel: 무료 (Hobby 플랜, 개인 사용 충분)
- Anthropic API: 사용량 기반 과금 (claude-sonnet 기준 파일 하나당 약 $0.01~0.05 수준)

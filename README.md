# Wusper Runn — 軟糖莊園消消樂

**Live Demo:** [https://runn.wusper.com](https://runn.wusper.com)

一款以溫暖卡通、Q彈果凍手感為核心設計的網頁消消樂遊戲，支援單人挑戰、線上即時匹配與雙人開房對戰，並以 Cloudflare Workers + Durable Objects 驅動低延遲 WebSocket 對戰同步。

## 核心特色

- **純手工生成卡通 Q 彈美術素材**：六款原創果凍角色（草莓麻糬、芒果布丁、抹茶果凍、藍莓泡泡、葡萄芋圓、蜜桃泡芙）、彩虹星糖、焦糖松露炸彈、蜂蜜果凍鎖、皇冠與對戰木湯匙徽章，搭配手繪甜點莊園背景。全站無賽博、無霓虹、無 Emoji。
- **物理彈簧與打擊爽感**：每顆方塊獨立執行阻尼彈簧形變（選取擠壓、墜落拉伸、落地扁平回彈與微呼吸律動），並結合高連擊微頓幀（Hitstop）、方向性鏡頭震動、衝擊波光環、果汁飛濺粒子與 Fever 2x 能量條。
- **多層次聲學合成音效引擎（Web Audio API）**：內建客製化立體聲空間卷積殘響（Convolution Reverb）、類比軟飽和（Soft Saturation）、主總線動態壓縮器與棋盤 X 軸立體聲定位。每次消除疊加次低音胸腔衝擊、原木馬林巴泛音、液態果凍共振破音、FM 晶體鐘聲與連擊遞進豎琴琶音，徹底告別廉價塑膠與玩具音效。
- **單人與雙人即時對戰**：
  - **單人限時 120 秒衝分**與**無盡舒壓模式**（自動記錄個人最高分）。
  - **快速線上匹配**（Durable Objects 全域佇列即時配對）。
  - **私人對戰房間**（一鍵產生 4 碼房號與邀請連結，朋友點擊即戰）。
  - **軟糖 AI 練習對戰**（隨時可單人模擬 90 秒攻防戰）。
  - 連擊與特殊消除會向對手發射**蜂蜜果凍鎖**並壓低對手防線體力，右側即時同步對手棋盤縮圖。

## 專案架構

```text
wusper-runn/
├── worker/
│   └── index.js            # Cloudflare Worker + RunnMatchmaker & RunnRoom Durable Objects
├── public/
│   ├── index.html          # 主介面
│   ├── styles.css          # 溫暖卡通與黏土按鈕樣式
│   ├── assets/             # 12 張原創生成遊戲素材 (PNG / WebP)
│   └── js/
│       ├── audio-engine.js # 多層聲學與空間殘響音效引擎
│       ├── game-core.js    # 8x8 消消樂引擎、彈簧物理與粒子特效
│       ├── net-client.js   # WebSocket 配對與對戰同步用戶端
│       └── main.js         # 大廳、單人、PvP 與 AI 狀態控制
├── wrangler.toml           # Cloudflare Workers + Static Assets + Durable Objects 設定
├── package.json
└── LICENSE                 # MIT
```

## 本地開發與部署

```bash
npm install
npm run dev
npm run deploy
```

## 授權條款

MIT License

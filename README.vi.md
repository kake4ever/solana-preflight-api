# Solana Preflight API (v0.1.0, testnet build)

Pay-per-call tools that AI agents use **before** they act on Solana:

| Endpoint | Price (default) | Trả về |
|---|---|---|
| `GET /v1/tx/{signature}/explain` | $0.02 USDC | Giải thích transaction bằng tiếng Anh + JSON: loại (swap, transfer, mint…), ví nào mất/được gì, programs, fee, status |
| `GET /v1/token/{mint}/check` | $0.01 USDC | Kiểm tra token trước khi trade: mint/freeze authority, Token-2022 extensions nguy hiểm, metadata mutable, top holders, tuổi token, risk score 0–100 |

- Thanh toán: **x402 v2**, USDC trên Solana. Không API key, không tài khoản. Agent gọi → nhận HTTP 402 → ký USDC → gọi lại → nhận data.
- **Không thu tiền khi lỗi**: input sai bị chặn bằng 400 *trước* paywall; tx/mint không tồn tại trả 404 và SDK **không settle** (đã test).
- Chỉ dùng **data on-chain công khai** đọc từ Solana RPC. Không bán lại data CoinGecko (điều khoản CoinGecko cấm). CoinGecko chỉ hiện trên trang demo miễn phí, có ghi "Data by Coingecko API".
- Tự động khai báo **Bazaar discovery** (input/output mẫu) để facilitator có hỗ trợ Bazaar list service này.
- Free routes: `/` (service info JSON), `/llms.txt`, `/openapi.json`, `/health`, `/demo/` (trang demo cho người, giới hạn 20 lần/giờ/IP).

## Trạng thái (2026-12-03)
- 26/26 tests pass (`npm test`), offline với RPC giả và facilitator giả: 402 challenge đúng (devnet USDC `4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU`, amount, payTo, feePayer, Bazaar), luồng trả tiền verify → trả data → settle, không settle khi 404, từ chối payment không hợp lệ.
- **Chưa chạy với Solana RPC thật hay facilitator thật**: máy build không ra được mạng Solana. Bước 2 bên dưới là lần chạy thật đầu tiên.
- Chưa deploy, chưa có ví, chưa list ở đâu.

## Chạy thử trên máy anh (không tốn tiền)

Cần Node 20+.

```bash
cd solana-preflight-api
npm ci
npm test
```

**1. Xem data thật, chưa bật paywall** (đọc mainnet, không thanh toán):
```bash
DEV_FREE=1 npm start
# mở http://localhost:4021/demo/  rồi dán 1 mint (vd USDC: EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v) hoặc 1 tx signature
```

**2. Bật paywall trên devnet** (tiền test, không phải tiền thật). Cần 1 địa chỉ devnet để nhận (chỉ public key):
```bash
PAY_TO=<devnet-public-address> PAYMENT_NETWORK=solana-devnet npm start
curl -i http://localhost:4021/v1/token/EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v/check
# phải thấy HTTP 402 và header PAYMENT-REQUIRED
```

**3. Đóng vai agent mua** (ví devnet dùng 1 lần, có devnet SOL + devnet USDC từ faucet công khai):
```bash
BUYER_KEYPAIR_FILE=./devnet-buyer.json node scripts/try-paid-call.js \
  http://localhost:4021/v1/token/EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v/check
```
Script chỉ trả trên devnet và từ chối mọi lần trả > $0.10.

## Cấu hình
Xem `.env.example`. Quan trọng:
- `PAY_TO`: địa chỉ **public** nhận USDC. Server không bao giờ cần private key hay seed phrase.
- `PAYMENT_NETWORK`: `solana-devnet` hoặc `solana-mainnet` (mainnet mặc định dùng PayAI facilitator, không cần API key).
- `DATA_RPC_URL`: RPC để đọc chain, một URL hoặc nhiều URL cách nhau bằng dấu phẩy (gọi lỗi thì tự chuyển sang URL kế). Public RPC của Solana bị rate limit; chạy thật nên dùng gói RPC trả phí hoặc free tier của nhà cung cấp RPC.
- `DEV_FREE=1`: tắt paywall, chỉ để test local; bị chặn trên mainnet.

## Lên mainnet (việc của Kenny, chưa làm)
1. Ví nhận: đưa địa chỉ public. Ví cần có USDC token account (tạo 1 lần, tốn chút SOL rent).
2. Deploy lên VPS: copy thư mục, `npm ci --omit=dev`, tạo `.env` với `PAYMENT_NETWORK=solana-mainnet`, cài `deploy/solana-preflight.service` (systemd, tự restart), đặt sau HTTPS (Caddy/Nginx) với 1 domain.
3. Thử 1 call mainnet bằng ví riêng ($0.01).
4. Listing (công khai, cần anh đồng ý): Bazaar tự list sau lần settle đầu qua facilitator hỗ trợ Bazaar; PR vào Pay.sh registry; x402-list / x402scan.
5. Theo dõi khi đi vắng: uptime monitor gọi `/health`.

## Long Tail hackathon (nếu anh chọn nộp)
- Track hợp: **AI agents** hoặc **Analytics/data**. Hạn 3:59 PM PT Dec 15.
- Câu chuyện: "pre-flight safety layer cho agent trên Solana, agent tự trả tiền per call qua x402".
- CoinGecko: bật `COINGECKO_API_KEY` cho trang `/demo/` (giá, market cap, 24h, có attribution). API trả tiền **không** chứa data CoinGecko.
- Còn thiếu cho bài nộp: URL public, video demo 2–3 phút, mô tả bài trên Superteam Earn. Cần đọc lại luật trên trang hackathon (bắt buộc dùng CoinGecko tới mức nào; sản phẩm có thu phí có được không).

## Cấu trúc
```
src/server.js       Express app, x402 paywall, free + demo routes
src/explain.js      transaction explainer (deterministic, không dùng LLM)
src/token-check.js  token safety check + risk score
src/rpc.js          Solana JSON-RPC client (chỉ đọc)
src/coingecko.js    market context cho demo (không nằm trong API trả tiền)
src/config.js       env config
public/index.html   trang demo
scripts/try-paid-call.js  buyer agent test trên devnet
test/               26 tests (node:test)
deploy/             systemd unit
```

Not financial advice. Risk score là heuristic; điểm thấp không có nghĩa token an toàn.

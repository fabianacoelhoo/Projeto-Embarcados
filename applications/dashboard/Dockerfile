# EchoMap - painel + broker MQTT para a nuvem (EC2). Imagem pequena (Alpine), sem build do front-end,
# rodando como usuário sem privilégios. O cabo USB não existe na nuvem: serialport fica de fora.
# Build: docker build -t echomap-dashboard applications/dashboard   (o compose em deploy/aws já faz isso)

FROM node:22-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
# só dependências de produção; serialport é opcional (só serve para o cabo USB no notebook)
RUN npm ci --omit=dev --omit=optional --no-audit --no-fund && npm cache clean --force

FROM node:22-alpine
ENV NODE_ENV=production \
    ECHOMAP_MODE=cloud \
    HOST=:: \
    PORT=3000 \
    DISCOVERY=0 \
    TRUST_PROXY=1 \
    DASHBOARD_TRUST_LOCALHOST=0
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY package.json config.json ./
COPY server ./server
COPY public ./public
COPY tools/simulator.js tools/ttc.mjs ./tools/
# o banco SQLite fica no volume /app/data (montado pelo compose); o usuário "node" já existe na imagem
RUN mkdir -p /app/data && chown -R node:node /app/data
USER node
EXPOSE 3000 1883
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD wget -qO- http://127.0.0.1:3000/api/health >/dev/null || exit 1
CMD ["node", "--no-warnings=ExperimentalWarning", "server/index.js", "--sem-usb"]

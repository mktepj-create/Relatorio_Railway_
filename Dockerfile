# ---------- build da interface ----------
FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
RUN npm run build && npm prune --omit=dev

# ---------- imagem final ----------
FROM node:22-bookworm-slim
ENV NODE_ENV=production
# LibreOffice (DOCX → PDF fiel ao modelo; .doc/.odt/.rtf → .docx), Poppler (prévia por página),
# Tesseract (OCR local em português para fotos e PDFs escaneados) e fontes métricas
# compatíveis com Arial, Times New Roman, Calibri e Cambria.
RUN apt-get update \
 && apt-get install -y --no-install-recommends libreoffice-writer-nogui poppler-utils fontconfig tesseract-ocr tesseract-ocr-por tesseract-ocr-eng \
    fonts-liberation fonts-liberation2 fonts-crosextra-carlito fonts-crosextra-caladea fonts-dejavu-core \
 && rm -rf /var/lib/apt/lists/* && fc-cache -f
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json ./
COPY server ./server
COPY shared ./shared
USER node
EXPOSE 3000
CMD ["node", "server/index.js"]

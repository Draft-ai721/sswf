FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci --ignore-scripts
COPY . .
RUN npm run build:railway

FROM node:24-bookworm-slim
ENV NODE_ENV=production DATA_DIR=/data HOUSE_DRAWING_PYTHON=/opt/house-reader/bin/python
RUN apt-get update && apt-get install -y --no-install-recommends python3 python3-venv libglib2.0-0 tesseract-ocr tesseract-ocr-chi-sim \
    && python3 -m venv /opt/house-reader \
    && /opt/house-reader/bin/pip install --no-cache-dir numpy==2.2.6 Pillow==12.1.1 opencv-python-headless==4.12.0.88 \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=build /app/dist/public ./dist/public
COPY --from=build /app/server ./server
COPY --from=build /app/worker ./worker
COPY --from=build /app/vendor/house-plan-designer ./vendor/house-plan-designer
COPY --from=build /app/shared ./shared
COPY --from=build /app/package.json ./package.json
EXPOSE 3000
CMD ["node", "server/index.mjs"]

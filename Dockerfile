# App-Abbild mit Node 24 (LTS), zwei Stufen:
#   prod  für den Betrieb (Vorgabe, ohne Entwicklungswerkzeuge)
#   dev   für die lokale Entwicklung (docker-compose.yml): Code eingebunden, Neustart bei Änderungen per nodemon
FROM node:24-alpine AS base
WORKDIR /app
COPY package.json package-lock.json ./

FROM base AS dev
ENV NODE_ENV=development
RUN npm ci && npm cache clean --force
COPY public ./public
COPY src ./src
RUN mkdir -p storage/uploads storage/mails && chown -R node:node storage
USER node
EXPOSE 3000
# Unter Windows/macOS kommen Dateiänderungen nicht als Ereignis im Container an, darum nachsehen per Abfrage (-L)
CMD ["npx", "nodemon", "-L", "--watch", "src", "--ext", "js,json", "src/server.js"]

FROM base AS prod
ENV NODE_ENV=production
RUN npm ci --omit=dev && npm cache clean --force
COPY public ./public
COPY src ./src
# Ablage für Uploads, PDFs und Mails (im Betrieb als Volume einbinden)
RUN mkdir -p storage/uploads storage/mails && chown -R node:node storage
USER node
EXPOSE 3000
CMD ["node", "src/server.js"]

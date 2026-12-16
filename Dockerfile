FROM node:26-slim

WORKDIR /usr/app
COPY ./package.json .
COPY ./tsconfig.json .
RUN pnpm install
RUN pnpm install -g ts-node typescript
COPY ./src ./src

CMD ["ts-node", "./src/index.ts"]

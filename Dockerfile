FROM node:20-slim

WORKDIR /usr/app
ENV PATH="/root/.local/share/pnpm/bin:$PATH"
COPY ./package.json .
COPY ./tsconfig.json .
COPY ./.npmrc .
RUN npm install -g pnpm
RUN pnpm install --allow-build @serialport/bindings-cpp --allow-build unrs-resolver --allow-build @parcel/watcher
RUN pnpm install -g ts-node typescript
COPY ./src ./src

CMD ["ts-node", "./src/index.ts"]

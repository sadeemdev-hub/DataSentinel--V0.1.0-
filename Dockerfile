FROM oven/bun:1

WORKDIR /app

COPY . .

RUN bun install && bun run build && \
    (command -v node >/dev/null 2>&1 || ln -s "$(command -v bun)" /usr/local/bin/node)

ENV NODE_ENV=production
ENV PORT=7860

EXPOSE 7860

CMD ["bun", "run", "start"]

FROM node:24-bookworm-slim AS frontend
WORKDIR /build
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY index.html vite.config.ts tsconfig.json ./
COPY src ./src
RUN npm run build

FROM ghcr.io/astral-sh/uv:0.12.23 AS uv
FROM postgres:18-trixie AS application
COPY --from=uv /uv /usr/local/bin/uv
WORKDIR /app
ENV UV_COMPILE_BYTECODE=1 UV_PYTHON_INSTALL_DIR=/opt/uv/python
COPY pyproject.toml uv.lock ./
RUN uv sync --locked --python 3.13 --no-dev --no-install-project
ENV PATH="/app/.venv/bin:$PATH" PYTHONUNBUFFERED=1 AWS_EC2_METADATA_DISABLED=true
COPY alembic.ini ./
COPY migrations ./migrations
COPY sam_api ./sam_api
COPY --from=frontend /build/dist ./dist
USER postgres
ENTRYPOINT []
CMD ["python", "-m", "uvicorn", "sam_api.main:create_app", "--factory", "--host", "0.0.0.0", "--port", "8000", "--forwarded-allow-ips", "*", "--workers", "1", "--ws-max-size", "262144"]

# Multi-stage production Dockerfile for SvelteKit static app
# Stage 1: Build the application
# Stage 2: Serve with nginx

# ============================================
# Stage 1: Builder
# ============================================
FROM node:24-alpine AS builder

# pnpm via corepack (bundled with Node) instead of piping a remote install script into a shell
RUN corepack enable

# Set working directory
WORKDIR /app

# Install dependencies first so this layer is cached until the manifest or lockfile changes
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile

# Copy source code (node_modules excluded via .dockerignore)
COPY . .

# Build the application (outputs to /app/build)
RUN pnpm run build

# ============================================
# Stage 2: Production Server
# ============================================
FROM nginx:alpine

# Copy built static files from builder stage
COPY --from=builder /app/build /usr/share/nginx/html

# Copy custom nginx configuration (optional - using default for now)
# If you need custom config, uncomment and create nginx.conf:
# COPY nginx.conf /etc/nginx/nginx.conf

# Expose port 80 (standard HTTP)
EXPOSE 80

# nginx runs in foreground by default in this image
CMD ["nginx", "-g", "daemon off;"]

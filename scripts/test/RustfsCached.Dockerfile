FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl && rm -rf /var/lib/apt/lists/* && mkdir -p /data
COPY rustfs /usr/local/bin/rustfs
EXPOSE 9000 9001
HEALTHCHECK --interval=2s --timeout=3s --start-period=10s --retries=30 \
  CMD curl -fsS http://127.0.0.1:9000/health/ready >/dev/null || exit 1
ENTRYPOINT ["rustfs"]
CMD ["/data"]

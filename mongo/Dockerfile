# Local Mongo for docker-compose.dev.yml and docker-compose.test.yml: a
# single-node replica set (Prisma needs one). With auth on, a replica set
# needs a keyfile; this one is for local use only.
# https://stackoverflow.com/a/73778367/8229853
FROM mongo:8
RUN echo "password" > /keyfile \
  && chmod 600 /keyfile \
  && chown 999:999 /keyfile
CMD ["--bind_ip_all", "--keyFile", "/keyfile", "--replSet", "rs0"]

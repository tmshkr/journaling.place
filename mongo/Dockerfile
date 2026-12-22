# Local Mongo for the dev and test stacks (docker-compose.yml): a
# single-node replica set (Prisma needs one). With auth on, a replica set
# needs a keyfile, which also grants full access to whoever has it, so each
# build makes its own.
# https://stackoverflow.com/a/73778367/8229853
FROM mongo:8
RUN openssl rand -base64 756 > /keyfile \
  && chmod 400 /keyfile \
  && chown 999:999 /keyfile
COPY entrypoint.sh /entrypoint.sh
ENTRYPOINT ["/entrypoint.sh"]
CMD ["--bind_ip_all", "--keyFile", "/keyfile", "--replSet", "rs0"]

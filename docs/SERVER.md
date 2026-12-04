# Running the sync server

The apps work on their own. A server is needed only to share one register
between several devices (office computer, laptops, phones) and their photos.
It runs on any machine with Docker: a computer in the office or a rented VPS.

## 1. Install Docker

- Linux: Docker Engine with the compose plugin (`docker compose version` must work).
- Windows, macOS: Docker Desktop.

## 2. Get the server files and set passwords

```sh
git clone https://github.com/abitcipher/platlot.git
cd platlot
cp deploy/.env.example deploy/.env
```

Edit `deploy/.env` and replace every value:

| Setting | What it is |
|---|---|
| `POSTGRES_PASSWORD` | Database password; nobody types it, make it long. |
| `RUSTFS_ACCESS_KEY`, `RUSTFS_SECRET_KEY` | Photo storage login; the secret needs at least 8 characters. |
| `PLATLOT_ADMIN_PASSWORD` | Typed once in the app to create the shared register. |
| `PLATLOT_PORT` | Port devices connect to (default 8080). |

## 3. Start it

```sh
docker compose -f deploy/docker-compose.yml up -d --build
curl http://localhost:8080/health      # {"status":"ok",...}
```

The first start builds the server (a few minutes). It then starts by itself
after reboots. Data lives in Docker volumes `platlot_pgdata` and
`platlot_rustfs`.

## 4. Connect the apps

The address devices use is this machine's address and port, for example
`http://192.168.1.20:8080` in an office network (find it with `ip addr` /
`ipconfig`). Allow that port in the firewall.

1. On the first device (with the data): **☰ Menu → Синхронізація → Створити спільний реєстр**,
   enter the server address, a device name, a register name and
   `PLATLOT_ADMIN_PASSWORD`.
2. In the same window, under **Запросити пристрій**, **Новий код** gives a
   one-time code (valid 7 days).
3. On every other device: **☰ Menu → Синхронізація → Приєднатися за кодом**, the server
   address, a device name and the code.

The admin device lists the devices and can revoke a lost one.

## Over the internet

The server speaks plain HTTP. In an office network that is fine; over the
internet put it behind HTTPS, for example with Caddy on the same machine
(`your.domain { reverse_proxy localhost:8080 }`), and connect the apps to
`https://your.domain`.

## Day to day

```sh
docker compose -f deploy/docker-compose.yml logs -f server   # what it is doing
docker compose -f deploy/docker-compose.yml stop             # stop
git pull && docker compose -f deploy/docker-compose.yml up -d --build   # update
```

Update the server together with the apps: the sync window warns when their
versions differ. Back up by copying the Docker volumes, or with
`docker compose -f deploy/docker-compose.yml exec postgres pg_dump -U platlot platlot > platlot.sql`
(photos are in the `platlot_rustfs` volume).

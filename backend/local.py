"""Local-only dev launcher. Never reads a cloud DATABASE_URL."""
import os
import secrets
import subprocess
import sys
from pathlib import Path
from urllib.parse import quote

ROOT = Path(__file__).resolve().parent
os.chdir(ROOT)
ENV = ROOT / ".env.local"


def local_env(db="buyer_cabinet"):
    if not ENV.exists():
        ENV.write_text("POSTGRES_PASSWORD=" + secrets.token_hex(24) + "\n", encoding="utf-8")
    password = ENV.read_text(encoding="utf-8").strip().removeprefix("POSTGRES_PASSWORD=")
    if not password or not password.isalnum():
        raise SystemExit("Invalid local password file")
    return dict(os.environ, DATABASE_URL=f"postgresql+psycopg://buyer:{quote(password)}@127.0.0.1:55432/{db}")


def call(args, env=None):
    subprocess.run(args, check=True, env=env)


def migrate(env):
    call([sys.executable, "-m", "alembic", "upgrade", "head"], env)


def seed(env):
    call([sys.executable, "-m", "app.seed"], env)


def main():
    command = sys.argv[1] if len(sys.argv) > 1 else ""
    if command in ("c5-init", "c5-test", "c5-serve"):
        env = local_env("buyer_cabinet_c5_dev1")
        if command == "c5-init":
            migrate(env)
            seed(env)
        elif command == "c5-test":
            call([sys.executable, "-X", "utf8", "-m", "pytest", "-q", "tests/test_api.py", "tests/test_v2.py", "tests/test_v3.py"], env)
        else:
            call([sys.executable, "-m", "uvicorn", "app.main:app", "--host", "127.0.0.1", "--port", "8002"], env)
        return
    if command in ("c4-init", "c4-test", "c4-http-test", "c4-serve"):
        # C4 uses the specifically authorized isolated database and port.
        db = "buyer_cabinet_c4_dev1"
        env = local_env(db)
        if command == "c4-init":
            probe = subprocess.run(["docker", "exec", "buyer-cabinet-v2-db", "psql", "-U", "buyer", "-d", "buyer_cabinet", "-Atc", "SELECT 1 FROM pg_database WHERE datname='buyer_cabinet_c4_dev1'"], check=True, capture_output=True, text=True)
            if probe.stdout.strip() != "1":
                call(["docker", "exec", "buyer-cabinet-v2-db", "createdb", "-U", "buyer", db])
            migrate(env)
            seed(env)
        elif command == "c4-test":
            call([sys.executable, "-X", "utf8", "-m", "pytest", "-q", "tests/test_api.py"], env)
            call([sys.executable, "-X", "utf8", "-m", "pytest", "-q", "tests/test_v2.py"], env)
        elif command == "c4-http-test":
            call([sys.executable, "-X", "utf8", "tests/c4_http_restart.py"], env)
        else:
            call([sys.executable, "-m", "uvicorn", "app.main:app", "--host", "127.0.0.1", "--port", "8001"], env)
        return
    env = local_env()
    compose = ["docker", "compose", "--env-file", ".env.local"]
    if command == "up":
        call(compose + ["up", "-d", "--wait"])
    elif command == "migrate":
        migrate(env)
    elif command == "seed":
        seed(env)
    elif command == "serve":
        call([sys.executable, "-m", "uvicorn", "app.main:app", "--host", "127.0.0.1", "--port", "8000"], env)
    elif command == "test":
        # Separate local database; integration tests cannot destroy demo sessions.
        probe = subprocess.run(["docker", "exec", "buyer-cabinet-v2-db", "psql", "-U", "buyer", "-d", "buyer_cabinet", "-Atc", "SELECT 1 FROM pg_database WHERE datname='buyer_cabinet_test'"], check=True, capture_output=True, text=True)
        if probe.stdout.strip() != "1":
            call(["docker", "exec", "buyer-cabinet-v2-db", "createdb", "-U", "buyer", "buyer_cabinet_test"])
        test_env = local_env("buyer_cabinet_test")
        migrate(test_env)
        seed(test_env)
        call([sys.executable, "-m", "pytest", "-q", *sys.argv[2:]], test_env)
    else:
        raise SystemExit("Usage: local.py up|migrate|seed|serve|test|c4-init|c4-test|c4-http-test|c4-serve|c5-init|c5-test|c5-serve")


if __name__ == "__main__":
    main()

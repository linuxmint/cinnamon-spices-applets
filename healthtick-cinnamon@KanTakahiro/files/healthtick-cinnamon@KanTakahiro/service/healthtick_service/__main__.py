import argparse

from .dbus_service import run

p = argparse.ArgumentParser(prog="healthtick_service")
p.add_argument("--db", help="database path (default: ~/.health-tick/data.db)")
run(p.parse_args().db)

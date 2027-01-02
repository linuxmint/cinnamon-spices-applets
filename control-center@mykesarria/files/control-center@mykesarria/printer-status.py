# SPDX-License-Identifier: GPL-3.0-or-later
"""Read the configured CUPS server. No printer or job is modified."""
import json
import os
import re
import shutil
import subprocess
import sys
from urllib.parse import unquote, urlsplit


def reasons(value):
    if isinstance(value, str):
        value = [value]
    return [r.strip()[:64] for r in value if isinstance(r, str) and r.strip()][:16] if isinstance(value, (list, tuple)) else []


def reason_warning(value):
    progress = {'none', 'job-incoming', 'job-data-insufficient', 'job-interpreting', 'job-outgoing',
                'job-printing', 'job-queued', 'job-queued-for-marker', 'job-spooling', 'job-transforming'}
    normal = {'connecting-to-device', 'warming-up', 'cups-waiting-for-job-completed'}
    values = [value] if isinstance(value, str) else value if isinstance(value, (list, tuple)) else []
    values = (r.strip() for r in values if isinstance(r, str) and r.strip())
    return any(not r.endswith('-report') and r not in progress and
               (re.sub(r'-(warning|error)$', '', r) not in normal or r.endswith(('-warning', '-error')))
               for r in values)


def accepting(printer):
    value = printer.get('printer-is-accepting-jobs')
    if type(value) in (bool, int) and value in (0, 1):
        return bool(value)
    # getPrinters normally omits accepting-jobs; CUPS_PRINTER_REJECTING is in printer-type.
    flags = printer.get('printer-type')
    return not bool(flags & 0x80000) if type(flags) is int else None


def snapshot(connection):
    printers = connection.getPrinters()
    default = connection.getDefault()
    jobs = connection.getJobs(which_jobs='not-completed', my_jobs=False,
                              # pycups discards each result without its requested job-id.
                              requested_attributes=['job-id', 'job-name', 'job-originating-user-name', 'job-printer-uri',
                                                    'job-state', 'job-state-reasons', 'job-state-message'])
    attention = any(p.get('printer-state') == 5 or accepting(p) is False or
                    reason_warning(p.get('printer-state-reasons')) for p in printers.values()) or \
                any(j.get('job-state') in (4, 6) or reason_warning(j.get('job-state-reasons')) for j in jobs.values())
    return {'backend': 'cups', 'total': len(jobs), 'printersTotal': len(printers), 'attention': attention,
            'printers': [{'id': name, 'name': str(p.get('printer-info') or name)[:160], 'default': name == default,
                          'state': p.get('printer-state', 0),
                          'accepting': accepting(p),
                          'message': str(p.get('printer-state-message') or '')[:256],
                          'reasons': reasons(p.get('printer-state-reasons'))}
                         for name, p in sorted(printers.items())[:64]],
            'jobs': [{'id': job_id, 'printer': unquote(urlsplit(j.get('job-printer-uri', '')).path.rsplit('/', 1)[-1]),
                      'name': str(j.get('job-name') or '')[:160], 'owner': str(j.get('job-originating-user-name') or '')[:80],
                      'state': j.get('job-state', 0), 'reasons': reasons(j.get('job-state-reasons')),
                      'message': str(j.get('job-state-message') or '')[:256]}
                     for job_id, j in sorted(jobs.items())[:50]]}


def cli_snapshot(run=subprocess.check_output):
    if not shutil.which('lpstat'):
        return {'error': 'client-missing'}

    def query(*args):
        try:
            return run(['lpstat', *args], text=True, timeout=2,
                       env={**os.environ, 'LC_ALL': 'C'}, stderr=subprocess.PIPE)
        except subprocess.CalledProcessError as error:
            if args[0] in ('-p', '-a') and str(error.stderr).strip() == 'lpstat: No destinations added.':
                return ''
            raise

    lines = query('-W', 'not-completed', '-l', '-o').splitlines()
    jobs = []
    for line in lines:
        match = re.match(r'^(\S+)-(\d+)\s+(\S+)\s+\d+(?:\s|$)', line)
        if match:
            jobs.append({'id': int(match[2]), 'printer': match[1], 'name': '', 'owner': match[3],
                         'state': 0, 'message': '', 'reasons': []})
        elif jobs and line.strip().startswith('Status:'):
            jobs[-1]['message'] = line.strip().partition(':')[2].strip()[:256]
        elif jobs and line.strip().startswith('Alerts:'):
            jobs[-1]['reasons'] = reasons(re.split(r'[,\s]+', line.strip().partition(':')[2].strip()))
    printers = []
    for line in query('-p', '-l').splitlines():
        match = re.match(r'^printer (\S+) (.*)', line)
        if match:
            printers.append({'id': match[1], 'name': match[1], 'default': False,
                             'state': 5 if match[2].startswith('disabled') else
                             4 if 'now printing' in match[2] else 3 if 'is idle' in match[2] else 0,
                             'accepting': None, 'message': '', 'reasons': []})
        elif printers and line[:1].isspace():
            printers[-1]['message'] = (printers[-1]['message'] + ' ' + line.strip()).strip()[:256]
    for option in ('-d', '-a'):
        try:
            output = query(option)
            if option == '-d':
                default = output.partition(':')[2].strip()
                for printer in printers:
                    printer['default'] = printer['id'] == default
            else:
                accepting = {m[1]: not m[2] for line in output.splitlines()
                             if (m := re.match(r'^(\S+) (not )?accepting requests', line))}
                for printer in printers:
                    printer['accepting'] = accepting.get(printer['id'])
        except subprocess.CalledProcessError:
            if option != '-d':
                raise
    attention = any(p['state'] == 5 or p['accepting'] is False for p in printers) or \
                any(reason_warning(j['reasons']) for j in jobs)
    return {'backend': 'lpstat', 'total': len(jobs), 'jobs': jobs[:50], 'attention': attention,
            'printersTotal': len(printers), 'printers': printers[:64]}


def encode_status(result):
    data = json.dumps(result, ensure_ascii=False, separators=(',', ':')).encode('utf-8')
    # Keep the response inside the applet's subprocess limit without changing totals.
    while len(data) > 60000 and (result.get('jobs') or result.get('printers')):
        (result['jobs'] if result.get('jobs') else result['printers']).pop()
        data = json.dumps(result, ensure_ascii=False, separators=(',', ':')).encode('utf-8')
    return data + b'\n'


def main():
    if sys.argv[1:] == ['--capabilities']:
        try:
            import cups
        except ImportError:
            available = bool(shutil.which('lpstat'))
        else:
            available = True
        sys.stdout.buffer.write(encode_status({'available': available}))
        return
    try:
        import cups
    except ImportError:
        try:
            result = cli_snapshot()
        except (OSError, subprocess.SubprocessError):
            result = {'error': 'unavailable'}
    else:
        try:
            cups.setPasswordCB(lambda _prompt: '')
            result = snapshot(cups.Connection())
        except (cups.IPPError, cups.HTTPError) as error:
            result = {'error': 'denied' if error.args[0] in (0x0401, 0x0403, 401, 403) else 'unavailable'}
        except (RuntimeError, OSError):
            result = {'error': 'unavailable'}
    sys.stdout.buffer.write(encode_status(result))


if __name__ == '__main__':
    main()

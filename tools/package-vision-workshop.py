#!/usr/bin/env python3
"""Package the portable Studio vision course plugin; omit tests and private data."""
import argparse
import hashlib
import json
import re
import subprocess
from os import environ
from pathlib import Path
from posixpath import dirname, join, normpath
from tempfile import TemporaryDirectory
from urllib.parse import unquote, urlsplit
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo


PLUGIN = 'rdk-vision-workshop'
ROOT = Path(__file__).resolve().parents[1] / 'plugins' / PLUGIN
ROOT_FILES = ('plugin.json', '.mcp.json', 'README.md')
PAYLOAD = {
    'mcp': {'.mjs'},
    'web': {'.html', '.css', '.mjs', '.json', '.jpg', '.png'},
    'device': {'.md', '.py'},
    'skills': {'.md', '.json'},
}
PRIVATE_DATA = re.compile(
    r'/Users/|/home/[^\s/]+/|192\.168\.|sk-[A-Za-z0-9_-]{16,}|BEGIN [A-Z ]*PRIVATE KEY'
)
MARKDOWN_LINK = re.compile(r'\[[^\]\n]*\]\((<[^>]+>|[^\s)]+)(?:\s+"[^"]*")?\)')


def sha256(data):
    return hashlib.sha256(data).hexdigest()


def source_entries(root):
    entries = {}

    def include(path):
        name = path.relative_to(root).as_posix()
        if path.resolve() != path or not path.is_file():
            raise ValueError(f'Invalid package source: {name}')
        data = path.read_bytes()
        if path.suffix not in {'.png', '.jpg'} and PRIVATE_DATA.search(data.decode('utf-8')):
            raise ValueError(f'Private data in package entry: {name}')
        entries[name] = data

    for name in ROOT_FILES:
        include(root / name)
    for directory, suffixes in PAYLOAD.items():
        folder = root / directory
        if folder.is_symlink() or not folder.is_dir():
            raise ValueError(f'Invalid package source directory: {directory}')
        for path in sorted(folder.rglob('*')):
            if path.is_symlink():
                raise ValueError(f'Symlink in package source: {path.relative_to(root)}')
            if path.is_file() and path.suffix in suffixes and not re.search(r'\.(test|spec)\.', path.name):
                include(path)
    return entries


def check_links(entries):
    for name, data in entries.items():
        if not name.endswith('.md'):
            continue
        for target in MARKDOWN_LINK.findall(data.decode('utf-8')):
            target = target.removeprefix('<').removesuffix('>')
            link = urlsplit(target)
            if link.scheme in {'http', 'https', 'mailto'} or target.startswith('#'):
                continue
            local_file = normpath(join(dirname(name), unquote(link.path)))
            if link.scheme or link.netloc or local_file not in entries:
                raise ValueError(f'Missing or non-portable package reference: {name} -> {target}')


def verify_mcp(installation, node, version):
    config = json.loads((installation / '.mcp.json').read_bytes())['mcpServers'][PLUGIN]
    if (config.get('transport'), config.get('command'), config.get('args')) != (
        'stdio', 'node', ['mcp/server.mjs'],
    ):
        raise ValueError('Invalid portable Workshop MCP entry')
    permissions = config['permissions']
    if permissions.get('default') != 'deny':
        raise ValueError('Workshop MCP must deny undeclared tools')

    fixture = installation.parent / 'session'
    fixture.mkdir()
    env = {key: environ[key] for key in ('PATH', 'SYSTEMROOT', 'WINDIR') if key in environ}
    env.update(HOME=str(fixture), USERPROFILE=str(fixture),
               RDK_VISION_COURSE_SESSION_DIR=str(fixture), ELECTRON_RUN_AS_NODE='1')
    requests = [
        {'jsonrpc': '2.0', 'id': 1, 'method': 'initialize', 'params': {
            'protocolVersion': '2024-11-05', 'capabilities': {},
            'clientInfo': {'name': 'workshop-package-check', 'version': '1'},
        }},
        {'jsonrpc': '2.0', 'id': 2, 'method': 'tools/list'},
    ]
    probe = subprocess.run(
        [node, *config['args']], cwd=installation, env=env, encoding='utf-8',
        input=''.join(json.dumps(request) + '\n' for request in requests),
        capture_output=True, timeout=15,
    )
    if probe.returncode != 0:
        raise ValueError(f'Extracted Workshop MCP failed to start:\n{probe.stderr.strip()}')
    try:
        responses = {reply['id']: reply['result'] for reply in
                     (json.loads(line) for line in probe.stdout.splitlines())}
        server = responses[1]['serverInfo']
        tools = responses[2]['tools']
        expected = {tool['name']: 'readonly' if tool['annotations']['readOnlyHint'] is True
                    else 'approval' for tool in tools}
    except (ValueError, KeyError, TypeError) as error:
        raise ValueError('Extracted Workshop MCP returned an invalid tool catalog') from error
    if server != {'name': PLUGIN, 'version': version}:
        raise ValueError('Extracted Workshop MCP version differs from the manifest')
    if not expected or len(expected) != len(tools) or permissions.get('tools') != expected:
        raise ValueError('Workshop MCP tool permissions differ from the extracted catalog')
    return len(tools)


def package(root, output, node='node'):
    entries = source_entries(root)
    manifest = json.loads(entries['plugin.json'])
    version = manifest['version']
    if manifest['name'] != PLUGIN or not re.fullmatch(r'[0-9]+\.[0-9]+\.[0-9]+', version):
        raise ValueError('Invalid Studio Workshop plugin name or version')
    check_links(entries)
    inventory = [{'path': name, 'bytes': len(data), 'sha256': sha256(data)}
                 for name, data in sorted(entries.items())]
    entries['SOURCE-MANIFEST.json'] = (json.dumps({
        'version': version, 'hardwareVerification': 'unverified', 'files': inventory,
    }, ensure_ascii=False, indent=2) + '\n').encode('utf-8')

    output.mkdir(parents=True, exist_ok=True)
    archive = output / f'{PLUGIN}-{version}.zip'
    with TemporaryDirectory(prefix='.vision-package-', dir=output) as staging:
        candidate = Path(staging) / archive.name
        with ZipFile(candidate, 'w') as zip_file:
            for name, data in sorted(entries.items()):
                zip_file.writestr(ZipInfo(f'{PLUGIN}/{name}'), data, compress_type=ZIP_DEFLATED)
        with ZipFile(candidate) as zip_file:
            if zip_file.testzip() is not None or any(
                zip_file.read(f'{PLUGIN}/{name}') != data for name, data in entries.items()
            ):
                raise ValueError('Workshop archive verification failed')
            zip_file.extractall(staging)
        tool_count = verify_mcp(Path(staging) / PLUGIN, node, version)
        archive_digest = sha256(candidate.read_bytes())
        candidate.replace(archive)

    return {'archive': str(archive), 'sha256': archive_digest, 'files': len(inventory), 'mcpTools': tool_count}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--node', default='node', help='Node or Studio Electron executable for the package smoke test')
    args = parser.parse_args()
    try:
        print(json.dumps(package(ROOT, args.output.resolve(), args.node)))
    except (OSError, ValueError, KeyError, TypeError, subprocess.TimeoutExpired) as error:
        parser.exit(1, f'{error}\n')

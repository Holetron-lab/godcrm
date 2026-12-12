"""Server-owned, retryable sorting fixture on the fixed staging API."""
import re
import ssl
import urllib.request

from core import ETC, canonical, decode, exact, identifier, integer, read_json

ORIGIN = 'https://dev.godcrm.ai'
MAX_RESPONSE = 65536


def fixture_name(body):
    identifier(body['run_id'])
    return 'qa_sort_' + body['run_id'].replace('-', '')


def configuration():
    value = read_json(ETC / 'sorting-fixture.json', 1024, private=True)
    exact(value, {'project_id'})
    integer(value['project_id'], 1, 2**31 - 1)
    return value


def cookies(session):
    values = []
    for cookie in session['storageState']['cookies']:
        name, value = cookie.get('name'), cookie.get('value')
        if (not isinstance(name, str) or not re.fullmatch(r'[A-Za-z0-9_-]+', name)
                or not isinstance(value, str) or not re.fullmatch(r'[A-Za-z0-9._~+/=%-]+', value)):
            raise ValueError('session_cookie')
        values.append(name + '=' + value)
    if not values:
        raise ValueError('api_session_required')
    return '; '.join(values)


def api(method, path, payload, session):
    if method not in {'GET', 'POST', 'DELETE'} or not re.fullmatch(r'/[A-Za-z0-9_?=&/-]+', path):
        raise ValueError('api_request')
    class NoRedirect(urllib.request.HTTPRedirectHandler):
        def redirect_request(self, req, fp, code, msg, headers, newurl):
            raise ValueError('api_redirect')
    opener = urllib.request.build_opener(
        urllib.request.ProxyHandler({}), NoRedirect(),
        urllib.request.HTTPSHandler(context=ssl.create_default_context()),
    )
    data = canonical(payload) if payload is not None else None
    request = urllib.request.Request(ORIGIN + '/api/v3' + path, data=data, method=method, headers={
        'Accept': 'application/json', 'Content-Type': 'application/json', 'Cookie': cookies(session),
    })
    try:
        with opener.open(request, timeout=1.5) as response:
            if response.status not in (200, 201) or response.headers.get_content_type() != 'application/json':
                raise ValueError('api_response')
            raw = response.read(MAX_RESPONSE + 1)
        if len(raw) > MAX_RESPONSE:
            raise ValueError('api_response_size')
        result = decode(raw)
        if not isinstance(result, dict) or result.get('success') is not True or 'data' not in result:
            raise ValueError('api_response')
        return result['data']
    except Exception:
        raise ValueError('staging_api') from None


def descriptor(table_id, column_id):
    integer(table_id, 1, 2**31 - 1)
    integer(column_id, 1, 2**31 - 1)
    return {'table_id': table_id, 'column_id': column_id}


def create(body, session, config, transport=api):
    name = fixture_name(body)
    result = transport('POST', '/tables', {
        'name': name, 'display_name': 'QA Sorting', 'project_id': config['project_id'], 'importId': body['run_id'],
        'columns': [
            {'name': 'name', 'displayName': 'Name', 'type': 'text', 'config': {}},
            {'name': 'status', 'displayName': 'Status', 'type': 'select',
             'config': {'options': ['Active', 'Archive']}},
        ],
    }, session)
    if not isinstance(result, dict) or not isinstance(result.get('table'), dict) or not isinstance(result.get('columns'), list):
        raise ValueError('fixture_response')
    status = [column for column in result['columns'] if isinstance(column, dict) and column.get('column_name') == 'status']
    if len(status) != 1:
        raise ValueError('fixture_column')
    value = descriptor(result['table'].get('id'), status[0].get('id'))
    for name_value, status_value in [('Alpha', 'Active'), ('Beta', 'Archive'), ('Gamma', 'Active')]:
        transport('POST', f"/tables/{value['table_id']}/rows",
                  {'data': {'name': name_value, 'status': status_value}}, session)
    return value


def owned_tables(body, session, config, transport):
    result = transport('GET', f"/tables?project_id={config['project_id']}", None, session)
    if not isinstance(result, list) or len(result) > 1000:
        raise ValueError('fixture_list')
    name = fixture_name(body)
    matches = [table for table in result if isinstance(table, dict) and table.get('name') == name]
    for table in matches:
        if table.get('project_id') != config['project_id'] or table.get('is_system') not in (False, 0, None):
            raise ValueError('fixture_owner')
        descriptor(table.get('id'), 1)
    return matches


def cleanup(body, session, config, transport=api):
    for table in owned_tables(body, session, config, transport):
        transport('DELETE', f"/tables/{table['id']}", None, session)
    if owned_tables(body, session, config, transport):
        raise ValueError('fixture_cleanup')

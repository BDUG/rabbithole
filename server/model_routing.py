"""Host-owned model selection by actual input content; no process execution."""
from copy import deepcopy

INPUT_TYPES = ('text', 'image', 'audio', 'video', 'file')
PART_TYPES = {'text': 'text', 'image_url': 'image', 'input_audio': 'audio',
              'video_url': 'video', 'input_video': 'video', 'file': 'file'}


def required_inputs(messages):
    if not isinstance(messages, list) or not messages:
        raise ValueError('Expected conversation messages')
    required = set()
    for message in messages:
        if not isinstance(message, dict) or message.get('role') not in {'system', 'user', 'assistant'}:
            raise ValueError('Invalid conversation message')
        content = message.get('content')
        if isinstance(content, str):
            required.add('text')
        elif isinstance(content, list) and content:
            for part in content:
                if not isinstance(part, dict) or part.get('type') not in PART_TYPES:
                    raise ValueError('Unsupported input content part')
                required.add(PART_TYPES[part['type']])
        else:
            raise ValueError('Expected text or nonempty input parts')
    return required


def target(value):
    if not isinstance(value, dict) or set(value) != {'kind', 'id'} or value['kind'] not in {'local', 'remote'}:
        raise ValueError('Select a local model or remote provider profile')
    identity = value['id']
    if not isinstance(identity, str) or not identity.strip() or len(identity) > 200 or any(ord(c) < 32 for c in identity):
        raise ValueError('Invalid model selection ID')
    return {'kind': value['kind'], 'id': identity}


def catalogue(remote_profiles, local_models):
    result = {}
    for kind, entries in (('remote', remote_profiles), ('local', local_models)):
        for entry in entries:
            identity = target({'kind': kind, 'id': entry['id']})
            key = (kind, identity['id'])
            if key in result:
                raise ValueError('Duplicate model selection ID')
            modalities = entry.get('inputModalities', ['text'])
            if not isinstance(modalities, list) or not modalities or any(x not in INPUT_TYPES for x in modalities):
                raise ValueError('Invalid model input capabilities')
            result[key] = {**deepcopy(entry), 'inputModalities': list(dict.fromkeys(['text', *modalities]))}
    return result


def normalize_routes(value, remote_profiles, local_models, *, legacy_default=None):
    models = catalogue(remote_profiles, local_models)
    if value is None:
        value = {'default': {'kind': 'remote', 'id': legacy_default}, 'inputs': {}}
    if not isinstance(value, dict) or set(value) - {'default', 'inputs'}:
        raise ValueError('Invalid input routing configuration')
    default = target(value.get('default'))
    inputs = value.get('inputs', {})
    if not isinstance(inputs, dict) or set(inputs) - set(INPUT_TYPES):
        raise ValueError('Unknown input routing type')
    overrides = {kind: target(selection) for kind, selection in inputs.items() if selection is not None}
    for selection in [default, *overrides.values()]:
        if (selection['kind'], selection['id']) not in models:
            raise ValueError('Selected model/profile is not in the saved catalogue')
    for kind, selection in overrides.items():
        if kind not in models[(selection['kind'], selection['id'])]['inputModalities']:
            raise ValueError(f'Selected model does not support {kind} input')
    return {'default': default, 'inputs': overrides}


def select(messages, routes, remote_profiles, local_models, *, legacy_default=None):
    normalized = normalize_routes(routes, remote_profiles, local_models, legacy_default=legacy_default)
    models = catalogue(remote_profiles, local_models)
    required = required_inputs(messages)
    # Text accompanies most media requests; its override applies to text-only
    # requests, rather than forcing every media request into a second provider.
    routed_types = required - {'text'} or {'text'}
    explicit = [normalized['inputs'][kind] for kind in INPUT_TYPES if kind in routed_types and kind in normalized['inputs']]
    unique = {(entry['kind'], entry['id']) for entry in explicit}
    if len(unique) > 1:
        raise ValueError('Mixed inputs have conflicting model overrides; choose one model supporting all supplied inputs')
    selection = explicit[0] if explicit else normalized['default']
    model = models[(selection['kind'], selection['id'])]
    if model.get('enabled') is False:
        raise ValueError('Selected provider is disabled; reactivate it in relay settings or choose another route')
    if not required <= set(model['inputModalities']):
        missing = ', '.join(sorted(required - set(model['inputModalities'])))
        raise ValueError('Selected model does not support supplied input: '+missing)
    return {**selection, 'model': deepcopy(model), 'requiredInputs': [kind for kind in INPUT_TYPES if kind in required]}

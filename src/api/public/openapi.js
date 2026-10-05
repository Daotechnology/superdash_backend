'use strict';

const config = require('../../config');

// OpenAPI 3.1 description of the public partner API.
//
// Hand-written rather than generated from the Joi schemas, because the two
// answer different questions: Joi says what we will accept, this says what we
// promise. Documentation generated from validation describes the code's
// current behaviour, which is exactly the thing a contract is supposed to
// outlive. Keep it in step with routes.js and serializers.js by hand.

const PUBLIC_BASE = process.env.PUBLIC_API_BASE_URL || 'https://api.qoraymobility.com';

const ref = (name) => ({ $ref: `#/components/schemas/${name}` });

const errorResponse = (description) => ({
  description,
  content: { 'application/json': { schema: ref('Error') } },
});

const openapi = {
  openapi: '3.1.0',
  info: {
    title: 'Qoray Mobility Partner API',
    version: '1.0.0',
    summary: 'Read-only access to Qoray charging stations, charge points and battery-swap cabinets, with live availability.',
    description: [
      'The Partner API publishes where Qoray stations are and whether they can be used right now.',
      '',
      'It is read-only. Starting, stopping and billing a charge are not part of this API and require a',
      'separate commercial agreement.',
      '',
      '### Authentication',
      'Every request needs an API key, sent as `Authorization: Bearer <key>` (preferred) or `X-Api-Key: <key>`.',
      'Keys are issued by Qoray and are environment-scoped: `qk_live_…` reaches production data, `qk_test_…` does not.',
      '',
      '### Freshness',
      'Availability is live. Each resource carries `last_seen_at`, the moment the device last contacted us.',
      'A device silent for more than 15 minutes is reported as `offline` and its connectors as `unknown` —',
      'we will not guess at a state we cannot observe.',
      '',
      '### Polling',
      'Use `GET /availability` for a fleet-wide snapshot rather than polling each station. Responses carry a',
      'strong `ETag`; send it back as `If-None-Match` and you will get a `304` and no body when nothing has changed.',
      '',
      '### Rate limits',
      'Per key, per minute. Every response carries `X-RateLimit-Limit`, `X-RateLimit-Remaining` and',
      '`X-RateLimit-Reset`. Exceeding it returns `429` with `Retry-After`.',
      '',
      '### Versioning',
      'The version is in the path (`/api/public/v1`). Inside a version we may add fields and endpoints, but we will',
      'not remove a field, change its type or change the meaning of a value. Breaking changes ship as `/v2`, and',
      '`/v1` is supported for at least 12 months afterwards, announced by email and by a `Sunset` response header.',
      'Treat unknown fields as additive and ignore them.',
    ].join('\n'),
    contact: { name: 'Qoray Mobility Partner Support', email: 'partners@qoraymobility.com' },
  },
  servers: [{ url: `${PUBLIC_BASE}/api/public/v1`, description: 'Production' }],
  security: [{ bearerAuth: [] }, { apiKeyAuth: [] }],
  tags: [
    { name: 'Stations', description: 'Sites where Qoray equipment is installed.' },
    { name: 'Chargers', description: 'EV charge points and their connectors.' },
    { name: 'Availability', description: 'Live, fleet-wide usability.' },
    { name: 'Account', description: 'Your key, its scopes and service health.' },
  ],
  paths: {
    '/stations': {
      get: {
        tags: ['Stations'],
        summary: 'List stations',
        description: 'Published stations, ordered by station id. Pass `include=availability` to attach the live rollup, or `near` to search by proximity.',
        operationId: 'listStations',
        parameters: [
          { name: 'type', in: 'query', schema: { type: 'string', enum: ['charge', 'swap'] } },
          { name: 'status', in: 'query', schema: { type: 'string', enum: ['active', 'inactive', 'maintenance'] } },
          { name: 'state', in: 'query', description: 'Nigerian state, case-insensitive exact match.', schema: { type: 'string' } },
          { name: 'near', in: 'query', description: 'Centre point as "latitude,longitude". Results gain `distance_km` and are ordered nearest first.', schema: { type: 'string', pattern: '^-?\\d{1,2}(\\.\\d+)?,\\s*-?\\d{1,3}(\\.\\d+)?$' }, example: '6.4305,3.4164' },
          { name: 'radius_km', in: 'query', description: 'Used with `near`.', schema: { type: 'number', default: 50, minimum: 0.1, maximum: 1000 } },
          { name: 'include', in: 'query', schema: { type: 'string', enum: ['availability'] } },
          { name: 'page', in: 'query', schema: { type: 'integer', default: 1, minimum: 1 } },
          { name: 'limit', in: 'query', schema: { type: 'integer', default: 50, minimum: 1, maximum: 200 } },
        ],
        responses: {
          200: {
            description: 'A page of stations.',
            headers: {
              ETag: { schema: { type: 'string' }, description: 'Send back as If-None-Match to get a 304 when unchanged.' },
              'X-RateLimit-Remaining': { schema: { type: 'integer' } },
            },
            content: {
              'application/json': {
                schema: {
                  allOf: [ref('Envelope'), {
                    type: 'object',
                    properties: { data: { type: 'array', items: ref('Station') }, meta: ref('PageMeta') },
                  }],
                },
              },
            },
          },
          304: { description: 'Not modified — your If-None-Match matched.' },
          401: errorResponse('Missing or invalid API key.'),
          403: errorResponse('Your key does not hold the required scope.'),
          422: errorResponse('Invalid or unrecognised query parameter.'),
          429: errorResponse('Rate limit exceeded.'),
        },
      },
    },
    '/stations/{id}': {
      get: {
        tags: ['Stations'],
        summary: 'Get one station with its equipment',
        description: 'Returns the station, its live availability rollup, and every charge point and swap cabinet on site.',
        operationId: 'getStation',
        parameters: [{ name: 'id', in: 'path', required: true, description: 'Station id, case-insensitive.', schema: { type: 'string' }, example: 'FEPAHO-CH-001' }],
        responses: {
          200: {
            description: 'The station.',
            content: {
              'application/json': {
                schema: {
                  allOf: [ref('Envelope'), {
                    type: 'object',
                    properties: {
                      data: {
                        allOf: [ref('Station'), {
                          type: 'object',
                          properties: {
                            chargers: { type: 'array', items: ref('Charger') },
                            cabinets: { type: 'array', items: ref('Cabinet') },
                          },
                        }],
                      },
                    },
                  }],
                },
              },
            },
          },
          404: errorResponse('No such published station.'),
        },
      },
    },
    '/stations/{id}/chargers': {
      get: {
        tags: ['Stations'],
        summary: 'List a station\'s charge points',
        operationId: 'listStationChargers',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: {
          200: {
            description: 'Charge points at this station.',
            content: { 'application/json': { schema: { allOf: [ref('Envelope'), { type: 'object', properties: { data: { type: 'array', items: ref('Charger') } } }] } } },
          },
          404: errorResponse('No such published station.'),
        },
      },
    },
    '/stations/{id}/cabinets': {
      get: {
        tags: ['Stations'],
        summary: 'List a station\'s battery-swap cabinets',
        operationId: 'listStationCabinets',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: {
          200: {
            description: 'Swap cabinets at this station.',
            content: { 'application/json': { schema: { allOf: [ref('Envelope'), { type: 'object', properties: { data: { type: 'array', items: ref('Cabinet') } } }] } } },
          },
          404: errorResponse('No such published station.'),
        },
      },
    },
    '/chargers': {
      get: {
        tags: ['Chargers'],
        summary: 'List charge points across the fleet',
        operationId: 'listChargers',
        parameters: [
          { name: 'station_id', in: 'query', schema: { type: 'string' } },
          { name: 'status', in: 'query', schema: ref('ChargerStatus') },
          { name: 'current_type', in: 'query', schema: { type: 'string', enum: ['ac', 'dc'] } },
          { name: 'page', in: 'query', schema: { type: 'integer', default: 1 } },
          { name: 'limit', in: 'query', schema: { type: 'integer', default: 50, maximum: 200 } },
        ],
        responses: {
          200: {
            description: 'A page of charge points.',
            content: { 'application/json': { schema: { allOf: [ref('Envelope'), { type: 'object', properties: { data: { type: 'array', items: ref('Charger') }, meta: ref('PageMeta') } }] } } },
          },
        },
      },
    },
    '/chargers/{id}': {
      get: {
        tags: ['Chargers'],
        summary: 'Get one charge point',
        description: 'The id is the OCPP charge point identity and is **case-sensitive** — unlike station ids.',
        operationId: 'getCharger',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' }, example: 'LAEKY02001' }],
        responses: {
          200: { description: 'The charge point.', content: { 'application/json': { schema: { allOf: [ref('Envelope'), { type: 'object', properties: { data: ref('Charger') } }] } } } },
          404: errorResponse('No such charge point at a published station.'),
        },
      },
    },
    '/availability': {
      get: {
        tags: ['Availability'],
        summary: 'Fleet-wide live availability',
        description: 'One compact snapshot of every published station. Use this for map and routing refreshes instead of polling stations individually.',
        operationId: 'getAvailability',
        responses: {
          200: {
            description: 'Live availability for every published station.',
            content: { 'application/json': { schema: { allOf: [ref('Envelope'), { type: 'object', properties: { data: { type: 'array', items: ref('StationAvailabilityRow') } } }] } } },
          },
          304: { description: 'Not modified.' },
        },
      },
    },
    '/me': {
      get: {
        tags: ['Account'],
        summary: 'Describe the calling API key',
        description: 'Confirms which key you are using, what it may reach and your rate limit. Requires no scope.',
        operationId: 'getMe',
        responses: {
          200: { description: 'Your key.', content: { 'application/json': { schema: { allOf: [ref('Envelope'), { type: 'object', properties: { data: ref('Me') } }] } } } },
          401: errorResponse('Missing or invalid API key.'),
        },
      },
    },
    '/health': {
      get: {
        tags: ['Account'],
        summary: 'Service health',
        description: 'Reports whether live device data is reachable, not merely whether the API process is running.',
        operationId: 'getHealth',
        responses: {
          200: { description: 'Health.', content: { 'application/json': { schema: { allOf: [ref('Envelope'), { type: 'object', properties: { data: ref('Health') } }] } } } },
        },
      },
    },
  },
  components: {
    securitySchemes: {
      bearerAuth: { type: 'http', scheme: 'bearer', description: 'Authorization: Bearer qk_live_…' },
      apiKeyAuth: { type: 'apiKey', in: 'header', name: 'X-Api-Key' },
    },
    schemas: {
      Envelope: {
        type: 'object',
        required: ['success', 'data', 'meta'],
        properties: {
          success: { type: 'boolean' },
          data: {},
          meta: {
            type: 'object',
            properties: {
              request_id: { type: 'string', description: 'Quote this when reporting a problem.' },
              generated_at: { type: 'string', format: 'date-time', description: 'When we answered. Not when the data was true — see each resource\'s last_seen_at.' },
            },
          },
        },
      },
      PageMeta: {
        type: 'object',
        properties: {
          page: { type: 'integer' },
          limit: { type: 'integer' },
          total: { type: 'integer' },
          total_pages: { type: 'integer' },
          has_more: { type: 'boolean' },
        },
      },
      Error: {
        type: 'object',
        required: ['success', 'message'],
        properties: {
          success: { type: 'boolean', const: false },
          message: { type: 'string', description: 'Human-readable, safe to log. Do not branch on this string — branch on error.code.' },
          data: { type: 'null' },
          error: {
            type: 'object',
            properties: {
              code: { type: 'string', enum: ['UNAUTHORIZED', 'FORBIDDEN', 'NOT_FOUND', 'VALIDATION_ERROR', 'RATE_LIMIT_EXCEEDED', 'BAD_REQUEST', 'INTERNAL_SERVER_ERROR'] },
              details: { type: 'array', items: { type: 'object', properties: { field: { type: 'string' }, message: { type: 'string' } } } },
              retry_after_seconds: { type: 'integer' },
            },
          },
        },
      },
      Coordinates: {
        type: 'object',
        description: 'Omitted entirely (null) when we do not hold a complete, trustworthy position. Never partially populated.',
        properties: { latitude: { type: 'number' }, longitude: { type: 'number' } },
      },
      Location: {
        type: 'object',
        properties: {
          address: { type: ['string', 'null'] },
          city: { type: ['string', 'null'] },
          state: { type: ['string', 'null'] },
          country: { type: 'string', const: 'NG' },
          coordinates: { oneOf: [ref('Coordinates'), { type: 'null' }] },
        },
      },
      Station: {
        type: 'object',
        properties: {
          id: { type: 'string', example: 'FEPAHO-CH-001', description: 'Stable public identifier. Case-insensitive on lookup.' },
          name: { type: 'string' },
          type: { type: 'string', enum: ['charge', 'swap'] },
          status: {
            type: 'string',
            enum: ['active', 'inactive', 'maintenance'],
            description: 'Our operational state for the site. `maintenance` and `inactive` stations are still listed — a driver needs to know the site exists and is closed — but nothing at them is reported usable.',
          },
          location: ref('Location'),
          availability: { oneOf: [ref('StationAvailability'), { type: 'null' }] },
          distance_km: { type: 'number', description: 'Present only on `near=` searches.' },
          updated_at: { type: ['string', 'null'], format: 'date-time' },
        },
      },
      ConnectorStatus: {
        type: 'string',
        enum: ['available', 'occupied', 'preparing', 'finishing', 'reserved', 'out_of_service', 'unknown'],
        description: [
          '`available` — free, a driver can plug in now.',
          '`occupied` — a vehicle is connected and drawing, or paused mid-session.',
          '`preparing` — plugged in, session starting. Not free.',
          '`finishing` — session ending, not yet free.',
          '`reserved` — held for a specific driver.',
          '`out_of_service` — faulted, or withdrawn by Qoray.',
          '`unknown` — the charger is not currently reporting to us.',
        ].join('\n'),
      },
      ChargerStatus: {
        type: 'string',
        enum: ['available', 'in_use', 'out_of_service', 'offline', 'unknown'],
        description: '`available` if any connector is free. `offline` means the unit has not contacted us in over 15 minutes.',
      },
      Connector: {
        type: 'object',
        properties: {
          connector_id: { type: 'integer', description: '1-based, as labelled on the unit.' },
          status: ref('ConnectorStatus'),
          ocpp_status: { type: ['string', 'null'], description: 'Raw OCPP 1.6 status. Informational only — not part of the stable contract.' },
          error_code: { type: ['string', 'null'], description: 'Raw OCPP error code when faulted, otherwise null.' },
          updated_at: { type: ['string', 'null'], format: 'date-time' },
        },
      },
      Tariff: {
        type: 'object',
        properties: {
          amount_per_kwh: { type: ['number', 'null'], description: 'Null means no published price — NOT free. Do not render null as zero.' },
          amount_per_swap: { type: ['number', 'null'] },
          currency: { type: 'string', const: 'NGN' },
        },
      },
      Charger: {
        type: 'object',
        properties: {
          id: { type: 'string', example: 'LAEKY02001', description: 'OCPP charge point identity. Case-sensitive.' },
          name: { type: 'string' },
          station_id: { type: ['string', 'null'] },
          station_name: { type: ['string', 'null'] },
          current_type: { type: 'string', enum: ['ac', 'dc'] },
          connector_standard: { type: ['string', 'null'], enum: ['Type2', 'CCS2', null] },
          max_power_kw: { type: ['number', 'null'] },
          tariff: ref('Tariff'),
          status: ref('ChargerStatus'),
          connectors: { type: 'array', items: ref('Connector') },
          connectors_total: { type: 'integer' },
          connectors_available: { type: 'integer' },
          last_seen_at: { type: ['string', 'null'], format: 'date-time' },
        },
      },
      Cabinet: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          name: { type: 'string' },
          station_id: { type: ['string', 'null'] },
          station_name: { type: ['string', 'null'] },
          tariff: ref('Tariff'),
          status: ref('ChargerStatus'),
          slots_total: { type: ['integer', 'null'] },
          batteries_present: { type: ['integer', 'null'], description: 'Batteries in the cabinet, including those still charging.' },
          batteries_available: { type: ['integer', 'null'], description: 'Batteries charged to at least 80% — what a rider can actually take.' },
          empty_slots: { type: ['integer', 'null'], description: 'Somewhere to return a depleted pack. A swap needs both this and a charged battery.' },
          last_seen_at: { type: ['string', 'null'], format: 'date-time' },
        },
      },
      StationAvailability: {
        type: 'object',
        properties: {
          chargers_total: { type: 'integer' },
          chargers_available: { type: 'integer' },
          connectors_total: { type: 'integer' },
          connectors_available: { type: 'integer' },
          cabinets_total: { type: 'integer' },
          batteries_available: { type: 'integer' },
          empty_slots: { type: 'integer' },
          can_charge_now: { type: 'boolean', description: 'At least one connector is free.' },
          can_swap_now: { type: 'boolean', description: 'At least one charged battery AND at least one empty slot.' },
        },
      },
      StationAvailabilityRow: {
        type: 'object',
        properties: {
          station_id: { type: 'string' },
          name: { type: 'string' },
          type: { type: 'string', enum: ['charge', 'swap'] },
          status: { type: 'string', enum: ['active', 'inactive', 'maintenance'] },
          availability: ref('StationAvailability'),
        },
      },
      Me: {
        type: 'object',
        properties: {
          client: {
            type: 'object',
            properties: {
              name: { type: 'string' },
              organization: { type: 'string' },
              environment: { type: 'string', enum: ['live', 'test'] },
              key_last_four: { type: 'string' },
              status: { type: 'string' },
            },
          },
          scopes: { type: 'array', items: { type: 'object', properties: { scope: { type: 'string' }, description: { type: 'string' } } } },
          rate_limit: { type: 'object', properties: { requests_per_minute: { type: 'integer' } } },
        },
      },
      Health: {
        type: 'object',
        properties: {
          status: { type: 'string', enum: ['ok', 'degraded'] },
          live_data: { type: 'string', enum: ['ok', 'degraded'] },
          device_offline_after_seconds: { type: 'integer' },
        },
      },
    },
  },
};

module.exports = { openapi, PUBLIC_BASE, APP_ENV: config.env };

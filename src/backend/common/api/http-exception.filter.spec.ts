import {
  ArgumentsHost,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Logger,
  NotFoundException,
  UnauthorizedException,
  UnprocessableEntityException,
} from '@nestjs/common';

import { ApiExceptionFilter } from './http-exception.filter';

function createHost(requestId: string | undefined = 'req-123') {
  const response = {
    status: jest.fn().mockReturnThis(),
    json: jest.fn().mockReturnThis(),
  };
  const host = {
    switchToHttp: () => ({
      getResponse: () => response,
      getRequest: () => ({ requestId }),
    }),
  } as unknown as ArgumentsHost;

  return { host, response };
}

describe('ApiExceptionFilter', () => {
  let filter: ApiExceptionFilter;
  let logError: jest.SpyInstance;

  beforeEach(() => {
    filter = new ApiExceptionFilter();
    logError = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it.each([
    [new BadRequestException('name is required'), 400, 'BAD_REQUEST', 'name is required'],
    [new UnauthorizedException('Invalid or expired link'), 401, 'UNAUTHORIZED', 'Invalid or expired link'],
    [new ForbiddenException('Not yours'), 403, 'FORBIDDEN', 'Not yours'],
    [new NotFoundException('Example not found'), 404, 'NOT_FOUND', 'Example not found'],
    [new ConflictException('Already exists'), 409, 'CONFLICT', 'Already exists'],
    [new UnprocessableEntityException('Bad shape'), 422, 'VALIDATION_ERROR', 'Bad shape'],
    [new HttpException('Too Many Requests', 429), 429, 'RATE_LIMITED', 'Too Many Requests'],
  ])('maps %p to status %i with code %s', (exception, status, code, message) => {
    const { host, response } = createHost();

    filter.catch(exception, host);

    expect(response.status).toHaveBeenCalledWith(status);
    expect(response.json).toHaveBeenCalledWith({
      error: { code, message, requestId: 'req-123' },
    });
  });

  it('keeps the status of an unmapped HTTP exception but reports INTERNAL_ERROR', () => {
    const { host, response } = createHost();

    filter.catch(new HttpException('Upstream unavailable', HttpStatus.SERVICE_UNAVAILABLE), host);

    expect(response.status).toHaveBeenCalledWith(503);
    expect(response.json).toHaveBeenCalledWith({
      error: { code: 'INTERNAL_ERROR', message: 'Upstream unavailable', requestId: 'req-123' },
    });
  });

  it('uses the default message of an exception thrown with no arguments', () => {
    const { host, response } = createHost();

    filter.catch(new UnauthorizedException(), host);

    expect(response.json).toHaveBeenCalledWith({
      error: { code: 'UNAUTHORIZED', message: 'Unauthorized', requestId: 'req-123' },
    });
  });

  it('joins an array of validation messages into one string', () => {
    const { host, response } = createHost();

    filter.catch(
      new BadRequestException({
        message: ['name must be a string', 'name should not be empty'],
        error: 'Bad Request',
        statusCode: 400,
      }),
      host,
    );

    expect(response.json).toHaveBeenCalledWith({
      error: {
        code: 'BAD_REQUEST',
        message: 'name must be a string, name should not be empty',
        requestId: 'req-123',
      },
    });
  });

  it('falls back to the exception message when the response object has none', () => {
    const { host, response } = createHost();

    filter.catch(new HttpException({ reason: 'custom payload' }, HttpStatus.CONFLICT), host);

    expect(response.status).toHaveBeenCalledWith(409);
    expect(response.json.mock.calls[0][0].error).toMatchObject({
      code: 'CONFLICT',
      message: 'Http Exception',
    });
  });

  it('does not log handled HTTP exceptions as errors', () => {
    const { host } = createHost();

    filter.catch(new NotFoundException(), host);

    expect(logError).not.toHaveBeenCalled();
  });

  it('hides the details of an unexpected error behind a generic 500', () => {
    const { host, response } = createHost();
    const error = new Error('connect ECONNREFUSED 10.0.0.5:8000 (table secret-table)');

    filter.catch(error, host);

    expect(response.status).toHaveBeenCalledWith(500);
    expect(response.json).toHaveBeenCalledWith({
      error: {
        code: 'INTERNAL_ERROR',
        message: 'Internal server error',
        requestId: 'req-123',
      },
    });
    expect(JSON.stringify(response.json.mock.calls[0][0])).not.toContain('ECONNREFUSED');
    expect(logError).toHaveBeenCalledWith('Unhandled exception', error.stack);
  });

  it('handles a thrown value that is not an Error', () => {
    const { host, response } = createHost();

    filter.catch('plain string failure', host);

    expect(response.status).toHaveBeenCalledWith(500);
    expect(response.json.mock.calls[0][0].error).toMatchObject({
      code: 'INTERNAL_ERROR',
      message: 'Internal server error',
    });
    expect(logError).toHaveBeenCalledWith('Unhandled exception', 'plain string failure');
  });

  it('leaves requestId undefined when the request never got one', () => {
    const response = { status: jest.fn().mockReturnThis(), json: jest.fn() };
    const host = {
      switchToHttp: () => ({ getResponse: () => response, getRequest: () => ({}) }),
    } as unknown as ArgumentsHost;

    filter.catch(new NotFoundException('Nope'), host);

    expect(response.json).toHaveBeenCalledWith({
      error: { code: 'NOT_FOUND', message: 'Nope', requestId: undefined },
    });
  });
});

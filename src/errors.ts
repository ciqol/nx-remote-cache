export class RemoteCacheError extends Error {
  constructor(
    message: string,
    readonly code: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = new.target.name;
  }
}

export class ConfigurationError extends RemoteCacheError {
  constructor(message: string, options?: ErrorOptions) {
    super(message, 'CONFIGURATION_ERROR', options);
  }
}

export class AuthenticationError extends RemoteCacheError {
  constructor(message: string, options?: ErrorOptions) {
    super(message, 'AUTHENTICATION_ERROR', options);
  }
}

export class InvalidArtifactError extends RemoteCacheError {
  constructor(message: string, options?: ErrorOptions) {
    super(message, 'INVALID_ARTIFACT', options);
  }
}

export class ProtocolError extends RemoteCacheError {
  constructor(message: string, options?: ErrorOptions) {
    super(message, 'PROTOCOL_ERROR', options);
  }
}

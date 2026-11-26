import { ExecutionContext, Injectable } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { AuthGuard } from '@nestjs/passport';

const ALLOWED_NATIVE_REDIRECT_PATTERNS = [
  /^http:\/\/127\.0\.0\.1:\d{2,5}\/callback$/,
  /^http:\/\/localhost:\d{2,5}\/callback$/,
  /^northstar:\/\/auth\/callback$/,
];

export function isAllowedNativeRedirectUri(uri: unknown): uri is string {
  if (typeof uri !== 'string' || uri.length > 256) return false;
  return ALLOWED_NATIVE_REDIRECT_PATTERNS.some((pattern) => pattern.test(uri));
}

@Injectable()
export class GoogleAuthGuard extends AuthGuard('google') {
  constructor(private readonly jwtService: JwtService) {
    super();
  }

  override getAuthenticateOptions(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest<{
      query?: { redirect_uri?: string };
    }>();
    const rawRedirectUri = req.query?.redirect_uri;

    if (isAllowedNativeRedirectUri(rawRedirectUri)) {
      const signedState = this.jwtService.sign(
        {
          type: 'google-native-oauth',
          redirectUri: rawRedirectUri,
        },
        { expiresIn: '10m' },
      );
      return { state: signedState };
    }

    return undefined;
  }
}

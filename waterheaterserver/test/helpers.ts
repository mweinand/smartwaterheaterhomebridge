import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Express } from 'express';

export async function listen(app: Express, host = '127.0.0.1'): Promise<Server> {
    const server = app.listen(0, host);
    await new Promise<void>(resolve => server.once('listening', resolve));
    return server;
}

export function serverPort(server: { address(): AddressInfo | string | null }): number {
    const address = server.address();
    if (!address || typeof address === 'string') {
        throw new Error('Server is not listening on a TCP port');
    }
    return address.port;
}

export function closeServer(server: {
    close(callback: (error?: Error | null) => void): unknown;
}): Promise<void> {
    return new Promise((resolve, reject) => {
        server.close(error => error ? reject(error) : resolve());
    });
}

export async function responseJson<T>(response: Response): Promise<T> {
    return await response.json() as T;
}

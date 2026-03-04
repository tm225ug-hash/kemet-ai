FROM node:20-alpine

WORKDIR /app

# Set environment variables
ENV PORT=3000
ENV NODE_ENV=production
ENV META_APP_ID=1855207411844906
ENV META_APP_SECRET=dacc4cf8ec2966bfc633dec7bbcc0975
ENV WHATSAPP_VERIFY_TOKEN=kemet_ai_secret_token
ENV ENCRYPTION_KEY=kemet_ai_super_secret_encryption_key_32

COPY package*.json ./
RUN npm install

COPY . .
RUN npm run build

EXPOSE 3000

CMD ["npx", "tsx", "server.ts"]

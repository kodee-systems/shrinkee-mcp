# Ruby (Rails, ...)

## Install

```bash
gem install shrinkee
```

## An upload handler

In a new project: `gem install rails && rails new app && cd app && bundle add shrinkee`

A minimal example: before it is public, require a sign-in or add rate limiting, and limit how many uploads run at once.

```ruby
# frozen_string_literal: true

# A Rails controller: put it in app/controllers/uploads_controller.rb.
require 'shrinkee'

# Makes an uploaded image smaller before it is kept.
class UploadsController < ApplicationController
  SHRINKEE = Shrinkee::Client.new(ENV.fetch('SHRINKEE_API_KEY'))

  def create
    image = params[:image]
    return refuse('Send an image in the field "image"', 400) unless image
    return refuse('The image is larger than 50 MiB', 413) if image.size > 50.megabytes

    send_optimized(image)
  rescue Shrinkee::ApiError => e
    Rails.logger.error("#{e.status} #{e.code}: #{e.message}")
    refuse('The image could not be processed', [413, 422].include?(e.status) ? e.status : 502)
  end

  private

  def send_optimized(image)
    result = SHRINKEE.optimize(image.tempfile, format: 'webp')
    send_data result.data, type: result.content_type, disposition: 'inline'
  end

  def refuse(message, status)
    render json: { error: message }, status: status
  end
end
```

## A thumbnail or another size

`resize` takes a width, a height or both. With one of them the proportions stay:

```ruby
result = client.resize('photo.jpg', width: 400, height: 400, format: 'webp')
File.binwrite('thumb.webp', result.data)
```

## When nothing can be gained

The original comes back and is not charged:

```ruby
result = client.optimize('logo.png')
if result.original_kept
  puts 'Already as small as it gets, not billed'
else
  File.binwrite('logo.png', result.data)
end
```

## Errors

```ruby
begin
  client.optimize('photo.jpg', format: 'webp')
rescue Shrinkee::ApiError => e
  if e.status == 402
    warn 'API billing or a card is needed: https://shrinkee.com/dashboard/billing'
  else
    warn "#{e.status} #{e.code}: #{e.message} (request #{e.request_id})"
  end
end
```

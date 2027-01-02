# Python (Django, Flask, FastAPI)

## Install

```bash
pip install shrinkee
```

The example is for Flask. In Django or FastAPI keep the same steps: read the uploaded file object in the view and pass it to `client.optimize`. Take the upload as a plain file (`forms.FileField`) and let Shrinkee judge it: Django's `ImageField` checks with Pillow, which rejects the HEIC photos of iPhones before they are sent.

## An upload handler

First: `pip install flask`

A minimal example: before it is public, require a sign-in or add rate limiting, and limit how many uploads run at once.

```python
import os

from flask import Flask, Response, request
from flask.typing import ResponseReturnValue

from shrinkee import ShrinkeeApiError, ShrinkeeClient

client = ShrinkeeClient(os.environ["SHRINKEE_API_KEY"])
app = Flask(__name__)

app.config["MAX_CONTENT_LENGTH"] = 51 * 1024 * 1024  # 50 MiB image plus the form around it


@app.post("/upload")
def upload() -> ResponseReturnValue:
    image = request.files.get("image")
    if image is None:
        return {"error": "Send an image in the field 'image'"}, 400

    try:
        result = client.optimize(image.stream, format="webp")
    except ShrinkeeApiError as error:
        app.logger.error("%s %s: %s", error.status, error.code, error.message)
        status = error.status if error.status in (413, 422) else 502
        return {"error": "The image could not be processed"}, status

    return Response(result.data, mimetype=result.content_type)




if __name__ == "__main__":
    app.run(port=3000)
```

## A thumbnail or another size

`resize` takes a width, a height or both. With one of them the proportions stay:

```python
result = client.resize("photo.jpg", width=400, height=400, format="webp")
Path("thumb.webp").write_bytes(result.data)
```

## When nothing can be gained

The original comes back and is not charged:

```python
result = client.optimize("logo.png")
if result.original_kept:
    print("Already as small as it gets, not billed")
else:
    Path("logo.png").write_bytes(result.data)
```

## Errors

```python
import os

from shrinkee import ShrinkeeApiError, ShrinkeeClient

client = ShrinkeeClient(os.environ["SHRINKEE_API_KEY"])

try:
    client.optimize("photo.jpg", format="webp")
except ShrinkeeApiError as error:
    if error.status == 402:
        print("API billing or a card is needed: https://shrinkee.com/dashboard/billing")
    else:
        print(f"{error.status} {error.code}: {error.message} (request {error.request_id})")
```

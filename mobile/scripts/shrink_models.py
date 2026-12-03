"""앱용 오선 인식 모델 만들기 (참고용 — mobile/models 에 이미 만들어 둔 파일이 있어요)

homr 0.7.1 모델 받는 곳: https://github.com/liebharc/homr/releases/download/onnx_checkpoints/
  segnet_308-3296ccd40960f90ca6ab9c035cca945675d30a0f.zip      → models/segnet.onnx  (가중치 16비트 저장, 계산은 32비트)
  encoder_pytorch_model_509-2293bba14bfea47d9d28411339362af15fce4c31.zip → models/encoder.onnx (8비트 압축)
  decoder_pytorch_model_509-2293bba14bfea47d9d28411339362af15fce4c31.zip → models/decoder.onnx (원본 그대로, 이미 8비트)

사용: pip install onnx onnxruntime && python shrink_models.py segnet.onnx encoder.onnx 출력폴더
"""
import sys

import numpy as np
import onnx
from onnx import TensorProto, helper, numpy_helper
from onnxruntime.quantization import QuantType, quantize_dynamic


def fp16_weights(src: str, dst: str, min_size: int = 1024) -> None:
    """큰 가중치만 16비트로 저장하고, 불러올 때 32비트로 바꿔 계산 (정확도 그대로, 크기 절반)"""
    m = onnx.load(src)
    g = m.graph
    new_inits, casts = [], []
    for init in g.initializer:
        if init.data_type == TensorProto.FLOAT and np.prod(init.dims) >= min_size:
            h = numpy_helper.from_array(numpy_helper.to_array(init).astype(np.float16), init.name + "__f16")
            new_inits.append(h)
            casts.append(helper.make_node("Cast", [h.name], [init.name], to=TensorProto.FLOAT, name=init.name + "__cast"))
        else:
            new_inits.append(init)
    del g.initializer[:]
    g.initializer.extend(new_inits)
    nodes = casts + list(g.node)
    del g.node[:]
    g.node.extend(nodes)
    onnx.save(m, dst)


if __name__ == "__main__":
    seg, enc, out = sys.argv[1], sys.argv[2], sys.argv[3]
    fp16_weights(seg, f"{out}/segnet.onnx")
    quantize_dynamic(enc, f"{out}/encoder.onnx", weight_type=QuantType.QUInt8, op_types_to_quantize=["MatMul", "Gemm"])
    print("ok")

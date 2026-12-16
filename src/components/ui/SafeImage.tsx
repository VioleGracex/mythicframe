import React, { useState, useEffect } from 'react';

interface SafeImageProps extends React.ImgHTMLAttributes<HTMLImageElement> {
  /** Called once when the image fails to load (lost path, expired link, bad data). */
  onBroken?: () => void;
}

/** <img> that shows a "missing image" placeholder instead of the browser's broken-image icon. */
const SafeImage: React.FC<SafeImageProps> = ({ src, onBroken, className = '', alt = '', ...rest }) => {
  const [failed, setFailed] = useState(!src);

  useEffect(() => { setFailed(!src); }, [src]);
  useEffect(() => { if (failed) onBroken?.(); }, [failed]); // eslint-disable-line react-hooks/exhaustive-deps

  if (failed) {
    return (
      <div className={`${className} flex flex-col items-center justify-center gap-1 bg-slate-900 text-slate-600`} title="Image file is missing">
        <i className="fa-regular fa-image text-2xl" />
        <span className="text-[10px] uppercase tracking-wider">Missing</span>
      </div>
    );
  }

  return <img src={src} alt={alt} className={className} onError={() => setFailed(true)} {...rest} />;
};

export default SafeImage;
